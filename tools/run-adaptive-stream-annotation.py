"""Replay video in real time with a fast gate and one authoritative recognizer."""
from __future__ import annotations

import argparse
import base64
import copy
import html
import json
import os
import queue
import subprocess
import sys
import threading
import time
import re
from collections import Counter
from pathlib import Path

# Match the low-impact live deployment profile before OpenCV/ORT initialize.
os.environ.setdefault("LCB_CV_THREADS", "2")
os.environ.setdefault("LCB_OCR_THREADS", "4")

import cv2
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognition.native import paddleocr_recognizer as native  # noqa: E402

import importlib.util  # noqa: E402

_HELPER_SPEC = importlib.util.spec_from_file_location(
    "lcb_realtime_annotation_helpers", ROOT / "tools" / "run-realtime-stream-annotation.py")
helpers = importlib.util.module_from_spec(_HELPER_SPEC)
_HELPER_SPEC.loader.exec_module(helpers)


def encode_frame(frame):
    ok, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 92])
    if not ok:
        raise RuntimeError("frame encoding failed")
    return base64.b64encode(encoded).decode("ascii")


def full_request(image_data, cache_key, construction_lock=None):
    catalog = helpers.CATALOG
    if construction_lock:
        catalog = [item for item in helpers.CATALOG
                   if item.get("id") == construction_lock[1]]
    return {
        "imageDataUrl": image_data, "normalizeFrame": False,
        "recognizeConstruction": True, "autoNodeSemantics": True,
        "recognizeBosses": True, "recognizeNodeMarkers": True,
        "recognizeCore": True, "diagnosticNodeBoxes": True,
        "autoPlayerGrid": True, "playerTemplates": helpers.PLAYERS,
        "playerRegion": {"x": 79, "y": 95, "width": 1022, "height": 504},
        "playerThreshold": .58, "nodeIconMode": "fuse",
        "nodeIconSchedule": "primary", "constructionCatalog": catalog,
        "nodeLexicon": helpers.LEXICON, "batchMaxWidth": 96,
        "reuseStaticRecognition": True, "staticCacheKey": cache_key,
        "staticCacheMaxHits": 300,
        "regions": [{"id": "actionPoints", "withoutDet": True, "digitOnly": True,
                     "roi": {"x": 1152, "y": 114, "width": 58, "height": 82}}],
    }


def light_request(image_data, cache_key, ranking_hint, include_nodes=False):
    """Cheap dynamic stage for frames without a construction change.

    ``include_nodes`` enables the native static-cache path for only changed
    node text strips.  Construction, icons, markers and bosses remain cached.
    """
    return {
        "imageDataUrl": image_data, "normalizeFrame": False,
        "recognizeConstruction": False, "constructionRankingHint": ranking_hint,
        "autoNodeSemantics": include_nodes, "recognizeBosses": False,
        "recognizeNodeMarkers": False, "recognizeCore": False,
        "diagnosticNodeBoxes": False, "autoPlayerGrid": True,
        "playerTemplates": helpers.PLAYERS,
        "playerRegion": {"x": 79, "y": 95, "width": 1022, "height": 504},
        "playerThreshold": .58, "constructionCatalog": helpers.CATALOG,
        "nodeLexicon": helpers.LEXICON, "nodeIconMode": "off",
        "reuseStaticRecognition": True, "staticCacheKey": cache_key,
        "staticCacheMaxHits": 300,
        "regions": [{"id": "actionPoints", "withoutDet": True,
                     "digitOnly": True,
                     "roi": {"x": 1152, "y": 114, "width": 58, "height": 82}}],
    }


def geometry_request(image_data, cache_key):
    """Run only the construction stage for a suspected scene transition.

    A transition frame is often caused by a modal/animation overlay while the
    underlying map is unchanged.  Ranking the map first avoids paying for a
    second full OCR/icon/player pass in that case.
    """
    return {
        "imageDataUrl": image_data, "normalizeFrame": False,
        "recognizeConstruction": True, "autoNodeSemantics": False,
        "recognizeBosses": False, "recognizeNodeMarkers": False,
        "recognizeCore": False, "diagnosticNodeBoxes": False,
        "autoPlayerGrid": False, "nodeIconMode": "off",
        "constructionCatalog": helpers.CATALOG,
        "reuseStaticRecognition": True, "staticCacheKey": cache_key,
        "staticCacheMaxHits": 300, "regions": [],
    }


def merge_light_result(base, light):
    """Overlay cheap dynamic channels on the last authoritative map result."""
    merged = copy.deepcopy(base or {})
    if not merged:
        return light
    if light.get("playerScan") is not None:
        merged["playerScan"] = light["playerScan"]
    dynamic = next((item for item in light.get("results", [])
                    if item.get("id") == "actionPoints"), None)
    if dynamic:
        results = [item for item in merged.get("results", [])
                   if item.get("id") != "actionPoints"]
        results.insert(0, dynamic)
        merged["results"] = results
    # Node-label incremental passes return the same fixed-grid ids as the
    # authoritative result. Replace only those observations and retain every
    # other cached semantic/marker/boss result.
    light_nodes = {str(item.get("id")): item for item in light.get("results", [])
                   if str(item.get("id", "")).startswith("node:")}
    if light_nodes:
        results = [light_nodes.get(str(item.get("id")), item)
                   for item in merged.get("results", [])]
        merged["results"] = results
    merged["diagnostics"] = {**(merged.get("diagnostics") or {}),
                              "stage": "light-player-ap",
                              "lightTimings": light.get("timings") or {}}
    return merged


def result_action_points(result):
    item = next((item for item in result.get("results", [])
                 if item.get("id") == "actionPoints"), None)
    text = str((item or {}).get("text") or "").strip()
    return int(text) if text.isdigit() else None


def result_player_slot(result):
    matches = (result.get("playerScan") or {}).get("matches") or []
    # The native scanner always reports its best candidate for diagnostics,
    # including candidates that failed the independent player confidence and
    # margin gate.  An unaccepted candidate is not a position observation:
    # using it here made an occluded player jump to an arbitrary grid slot and
    # subsequently polluted the persistent map memory.
    accepted = [item for item in matches
                if item.get("accepted") is True
                and float(item.get("score") or 0) >= .72
                and float(item.get("margin") or 0) >= .02]
    if not accepted:
        return None
    candidate = str(accepted[0].get("candidateId") or "")
    match = re.search(r"r(\d+)-c(\d+)$", candidate)
    return f"r{match.group(1)}c{match.group(2)}" if match else candidate


EMPTY_NODE_LABELS = {"空节点", "林间空地", "空地", "empty", "empty node"}


def node_confidence(item):
    """Return the strongest semantic confidence exposed by the native result."""
    semantic = item.get("semantic") or {}
    values = [item.get("confidence"), semantic.get("confidence"),
              semantic.get("score"), semantic.get("similarity")]
    numbers = []
    for value in values:
        try:
            number = float(value)
        except (TypeError, ValueError):
            continue
        if 0 <= number <= 1:
            numbers.append(number)
    return max(numbers, default=0.0)


def is_empty_node(item):
    semantic = item.get("semantic") or {}
    value = str(item.get("text") or semantic.get("prediction") or
                semantic.get("nearest") or "").strip().lower()
    return value in {label.lower() for label in EMPTY_NODE_LABELS}


class VisualMapMemory:
    """Small Python mirror of the production floor/construction lock for reports."""

    def __init__(self):
        self.sequence = 0
        self.locks = {}
        self.pending_locks = {}
        self.current_floor = self.current_id = None
        self.pending_floor = None
        self.maps = {}
        self.marker_maps = {}
        self.pending_markers = {}
        # Prospective complete marker layouts.  Keeping this separate from
        # marker_maps prevents `{a,b} -> {b,c}` transitions from becoming the
        # permanently accumulated `{a,b,c}` set.
        self.pending_marker_layouts = {}
        self.pending_marker_relocations = {}
        self.marker_mutation_frames = 0
        # Slots retired after a confirmed replacement are temporarily
        # quarantined.  During a shop transition the detector can briefly
        # re-emit the old purple glyphs (animation/transition residue);
        # accepting them would make the global memory grow by accumulation.
        self.retired_marker_slots = {}
        self.marker_retire_cooldown = 0
        self.last_player = self.last_ap = None

    def request_lock(self):
        if self.pending_floor:
            return None
        locked = self.locks.get(self.current_floor)
        return (self.current_floor, locked) if locked else None

    def _observe_lock(self, floor, construction_id):
        if floor is None or not construction_id or floor in self.locks:
            return self.locks.get(floor)
        previous = self.pending_locks.get(floor)
        count = previous[1] + 1 if previous and previous[0] == construction_id else 1
        self.pending_locks[floor] = (construction_id, count)
        if count >= 2:
            self.locks[floor] = construction_id
            del self.pending_locks[floor]
        return self.locks.get(floor)

    def observe(self, result):
        self.sequence += 1
        accepted = bool((result.get("mapPresence") or {}).get("accepted"))
        best = ((result.get("constructionRanking") or {}).get("candidates") or [{}])[0]
        raw_id = best.get("id")
        floor_evidence = (result.get("constructionRanking") or {}).get("floorEvidence") or {}
        floor = (floor_evidence.get("floor")
                 if floor_evidence.get("status") == "confirmed" else best.get("floor"))
        floor = int(floor) if floor is not None else None
        events = []
        locked = self._observe_lock(floor, raw_id) if accepted else self.locks.get(floor)
        if self.current_floor is None and accepted:
            self.current_floor, self.current_id = floor, locked or raw_id
        elif accepted and floor is not None and floor != self.current_floor:
            signature = (floor, locked or raw_id)
            if self.pending_floor and self.pending_floor[:2] == signature:
                self.pending_floor = (*signature, self.pending_floor[2] + 1)
            else:
                self.pending_floor = (*signature, 1)
            if self.pending_floor[2] >= 2:
                old = self.current_floor
                self.current_floor, self.current_id = signature
                self.pending_floor = None
                events.append(f"floor:{old}->{self.current_floor}")
        elif accepted:
            self.pending_floor = None
            if locked:
                self.current_id = locked
        active_lock = self.locks.get(self.current_floor)
        if active_lock:
            self.current_id = active_lock
        conflict = bool(accepted and floor == self.current_floor and active_lock
                        and raw_id and raw_id != active_lock)
        visible = set()
        key = (self.current_floor, self.current_id)
        memory = self.maps.setdefault(key, {}) if all(value is not None for value in key) else {}
        marker_slots = self.marker_maps.setdefault(key, {}) if all(value is not None for value in key) else {}
        markers_by_slot = {}
        player = result_player_slot(result)
        player_moved = bool(player and self.last_player and player != self.last_player)
        if player_moved:
            self.marker_mutation_frames = max(self.marker_mutation_frames, 2)
        if accepted and not conflict and floor == self.current_floor:
            regions = result.get("nodeRegions") or {}
            for item in result.get("results", []):
                ident = str(item.get("id") or "")
                if not ident.startswith("node:"):
                    continue
                slot = ident.removeprefix("node:")
                region = regions.get(ident) or {}
                if region.get("observedBox"):
                    visible.add(slot)
                semantic = item.get("semantic") or {}
                # A fixed-grid expansion produces entries for every valid
                # cell, including cells whose icon/text was not observed in
                # this frame.  Those inferred entries are useful for drawing
                # diagnostics but are not evidence for global memory.
                if not region.get("observedBox") or not semantic.get("accepted"):
                    continue
                # When the player marker occludes the label, PaddleOCR can
                # return a short/garbled string or even the portal label.  The
                # independent icon pass is still reliable in this small ROI;
                # use it only for the confirmed player slot and only when the
                # scrap-shop candidate is strong and not materially behind
                # the portal candidate.  This mirrors the renderer repair in
                # app.js while keeping the replay path self-contained.
                if slot == player:
                    icon = item.get("iconEvidence") or {}
                    candidates = icon.get("candidates") or []
                    scores = {str(c.get("template") or ""): float(c.get("score") or 0)
                              for c in candidates}
                    scrap = scores.get("scrap_shop", 0.0)
                    portal = scores.get("portal", 0.0)
                    raw_text = str(item.get("text") or semantic.get("raw") or "")
                    if scrap >= .68 and (not portal or scrap >= portal - .035) or "秘境" in raw_text:
                        item = dict(item)
                        item["text"] = "秘境行商"
                        item["semantic"] = dict(semantic,
                                                 prediction="秘境行商",
                                                 nearest="秘境行商",
                                                 accepted=True)
                candidate_confidence = node_confidence(item)
                candidate_empty = is_empty_node(item)
                previous = memory.get(slot)
                previous_confidence = float((previous or {}).get("confidence") or 0)
                # Low-confidence observations are diagnostics only.  In
                # particular, a missing/occluded player marker often makes
                # the OCR fallback emit "空节点" for many cells at once;
                # allowing those values into memory destroys the last known
                # map.  Empty-node replacement is intentionally stricter
                # than semantic repair because an actual empty cell can be
                # confirmed by the dedicated icon/template evidence.
                # .92 matches the native icon/OCR confirmation floor used by
                # the tracker; lower values stay as frame-local diagnostics.
                minimum = .92 if candidate_empty else .80
                if candidate_confidence < minimum:
                    continue
                if previous and candidate_empty and not is_empty_node(previous):
                    # When the player sprite is occluded by the node-event
                    # panel, the pixel-empty prefilter reports empty with a
                    # deceptively perfect score for many cells.  Without an
                    # independently visible player, never use that frame to
                    # replace a known non-empty semantic.
                    if not player or candidate_confidence < .94:
                        continue
                if previous and not candidate_empty and candidate_confidence < max(.80, previous_confidence + .03):
                    continue
                memory[slot] = {"slot": slot, "text": str(item.get("text") or "未知"),
                                "confidence": candidate_confidence,
                                "lastSeen": self.sequence}
            # Marker recognition is deliberately conservative.  Ambiguous or
            # low-score one-frame detections must remain diagnostics only; they
            # are not allowed to create a purple badge in global memory.
            marker_candidates = {}
            # Snapshot confirmed slots before this frame.  Without this
            # snapshot, a newly confirmed target is mistaken for an existing
            # slot and old markers can never be retired after entering a shop.
            previous_by_identity = {}
            for marker_key, old_slot in marker_slots.items():
                old_identity = marker_key[0] if isinstance(marker_key, tuple) else marker_key
                previous_by_identity.setdefault(old_identity, set()).add(old_slot)
            # Marker recognition is an independent fixed-grid scan.  It must
            # not depend on semantic OCR having emitted a result for the same
            # slot: a blurred/occluded label can suppress the OCR item while
            # the upper-right marker is still perfectly visible.  Include all
            # grid evidence exposed by the native recognizer (results,
            # nodeRegions and nodeCenters) when validating marker slots.
            valid_slots = {str(item.get("id") or "").removeprefix("node:")
                           for item in result.get("results", [])
                           if str(item.get("id") or "").startswith("node:")}
            valid_slots.update(str(item).removeprefix("node:")
                               for item in (result.get("nodeRegions") or {}).keys()
                               if str(item).startswith("node:"))
            valid_slots.update(str(item).removeprefix("node:")
                               for item in (result.get("nodeCenters") or {}).keys()
                               if str(item).startswith("node:"))
            for marker in ((result.get("nodeMarkers") or {}).get("markers") or []):
                # The shipped 02/03 marker artwork is byte-identical.  The
                # native classifier therefore (correctly) returns an
                # ``ambiguous`` result with both candidates even though the
                # presence itself is certain.  Do not drop that visible
                # marker from the global map: retain a canonical identity for
                # rendering and carry the ambiguity in the evidence.  Only
                # this explicit indistinguishable pair is promoted; generic
                # ambiguous results remain rejected below.
                marker_status = str(marker.get("status") or "")
                marker_candidates_hint = [str(item).strip() for item in (marker.get("candidates") or []) if str(item).strip()]
                identity = str(marker.get("markerId") or "").strip()
                if (not identity and marker_status == "ambiguous"
                        and set(marker_candidates_hint) >= {"rogue_6_bubble_02", "rogue_6_bubble_03"}):
                    marker = dict(marker)
                    marker["markerId"] = "rogue_6_bubble_02"
                    marker["displayName"] = "未知标记（02/03）"
                    identity = "rogue_6_bubble_02"
                slot = str(marker.get("nodeId") or "").removeprefix("node:")
                marker_is_confirmable = marker_status == "confirmed" or (
                    marker_status == "ambiguous"
                    and identity == "rogue_6_bubble_02"
                    and set(marker_candidates_hint) >= {"rogue_6_bubble_02", "rogue_6_bubble_03"})
                if (not identity or not slot or slot not in valid_slots
                        or not marker_is_confirmable
                        # The native recognizer's confirmed boundary is
                        # threshold + ambiguousBand (= 1.02 with the shipped
                        # model).  Requiring 1.10 here silently discarded a
                        # legitimate third purple badge; temporal confirmation
                        # below is the right second guard instead.
                        or float(marker.get("presenceScore") or 0) < 1.02):
                    continue
                marker_key = (identity, slot)
                retired = self.retired_marker_slots.get((key, identity), set())
                active_slots = {old_slot for marker_key, old_slot in marker_slots.items()
                                if (marker_key[0] if isinstance(marker_key, tuple) else marker_key) == identity
                                and old_slot not in retired}
                # Keep a retired slot suppressed while at least one slot from
                # the replacement set is still active.  This handles the
                # repeated old-frame artefacts seen during shop transitions;
                # it does not prevent a later, fully confirmed relocation back
                # once the replacement set has disappeared.
                if slot in retired and active_slots:
                    continue
                previous = marker_candidates.get(marker_key)
                if previous is None or float(marker.get("presenceScore") or 0) > float(previous.get("presenceScore") or 0):
                    marker_candidates[marker_key] = marker
            observed_by_identity = {}
            for marker in marker_candidates.values():
                identity = str(marker.get("markerId") or "").strip()
                slot = str(marker.get("nodeId") or "").removeprefix("node:")
                observed_by_identity.setdefault(identity, set()).add(slot)
            layout_changes = {}
            for identity, observed_slots in observed_by_identity.items():
                previous_slots = previous_by_identity.get(identity, set())
                missing = previous_slots - observed_slots
                additions = observed_slots - previous_slots
                if previous_slots and (missing or additions):
                    layout_changes[identity] = (missing, additions)
            # Commit a complete replacement atomically after two matching
            # snapshots, including partial-overlap moves.  Until then the
            # confirmed old layout remains public and new slots are held back.
            held_layout_identities = set()
            for identity, (missing, additions) in layout_changes.items():
                observed_slots = observed_by_identity.get(identity, set())
                signature = tuple(sorted(observed_slots))
                prior = self.pending_marker_layouts.get((key, identity))
                count = prior[1] + 1 if prior and prior[0] == signature else 1
                self.pending_marker_layouts[(key, identity)] = (signature, count)
                held_layout_identities.add(identity)
                if count < 2:
                    continue
                for marker_key, old_slot in list(marker_slots.items()):
                    old_identity = marker_key[0] if isinstance(marker_key, tuple) else marker_key
                    if old_identity == identity and old_slot not in observed_slots:
                        marker_slots.pop(marker_key, None)
                        self.retired_marker_slots.setdefault((key, identity), set()).add(old_slot)
                for marker in marker_candidates.values():
                    marker_identity = str(marker.get("markerId") or "").strip()
                    marker_slot = str(marker.get("nodeId") or "").removeprefix("node:")
                    if marker_identity == identity and marker_slot in observed_slots:
                        marker_slots[(identity, marker_slot)] = marker_slot
                self.pending_marker_layouts.pop((key, identity), None)
                self.marker_retire_cooldown = max(self.marker_retire_cooldown, 6)
            for marker in marker_candidates.values():
                identity = str(marker.get("markerId") or "").strip()
                slot = str(marker.get("nodeId") or "").removeprefix("node:")
                if identity in held_layout_identities:
                    continue
                signature = (identity, slot)
                # Identity is not globally unique: the same purple marker
                # type can legitimately occur on several nodes.
                pending_key = (key, identity, slot)
                pending = self.pending_markers.get(pending_key)
                count = pending[1] + 1 if pending and pending[0] == slot else 1
                self.pending_markers[pending_key] = (slot, count)
                if count >= 2:
                    marker_slots[(identity, slot)] = slot
                    self.pending_markers.pop(pending_key, None)
            # A marker can disappear legitimately when the player enters a
            # node/shop, but not because of one missed frame.  Retire old
            # slots only after a confirmed player transition and two matching
            # marker observations; otherwise preserve the session memory.
            # `observed_by_identity` was computed before the incremental path
            # so it includes every candidate in this frame, including layouts
            # held for atomic replacement.
            disjoint_marker_change = any(
                previous_by_identity.get(identity, set()) and slots
                and previous_by_identity.get(identity, set()).isdisjoint(slots)
                for identity, slots in observed_by_identity.items())
            allow_marker_mutation = ((self.marker_mutation_frames > 0 or disjoint_marker_change)
                                     and not layout_changes)
            if allow_marker_mutation:
                identities = set(previous_by_identity) | set(observed_by_identity)
                for identity in identities:
                    observed_slots = observed_by_identity.get(identity, set())
                    previous_slots = previous_by_identity.get(identity, set())
                    missing = previous_slots - observed_slots
                    additions = observed_slots - previous_slots
                    signature = tuple(sorted(observed_slots))
                    pending_key = (key, identity)
                    prior = self.pending_marker_relocations.get(pending_key)
                    # A marker can disappear without a replacement when the
                    # player enters a shop (or a node consumes the badge).
                    # The old implementation only started this transaction
                    # when `prior` already existed, so the first disappearance
                    # frame was discarded and the second frame had no pending
                    # state to complete.  The old slot then lived forever in
                    # global memory.  Start a two-frame transaction for both
                    # disappearance-only and replacement layouts, matching the
                    # production VideoObservationTracker semantics.
                    if not missing:
                        self.pending_marker_relocations.pop((key, identity), None)
                        continue
                    if not additions and not (self.marker_mutation_frames > 0 or disjoint_marker_change):
                        self.pending_marker_relocations.pop((key, identity), None)
                        continue
                    count = prior[1] + 1 if prior and prior[0] == signature else 1
                    self.pending_marker_relocations[pending_key] = (signature, count)
                    if count >= 2:
                        self.marker_retire_cooldown = max(self.marker_retire_cooldown, 6)
                        for marker_key, old_slot in list(marker_slots.items()):
                            old_identity = marker_key[0] if isinstance(marker_key, tuple) else marker_key
                            if old_identity == identity and old_slot not in observed_slots:
                                marker_slots.pop(marker_key, None)
                                self.retired_marker_slots.setdefault((key, identity), set()).add(old_slot)
                        self.pending_marker_relocations.pop(pending_key, None)
            # A disjoint, non-empty marker set is strong evidence of a shop or
            # node transition even when the player template is occluded and no
            # player-moved event was emitted.  Arm the same two-frame mutation
            # window used for confirmed movement; additions with overlap are
            # intentionally left untouched.
            if disjoint_marker_change:
                self.marker_mutation_frames = max(self.marker_mutation_frames, 2)
            self.marker_mutation_frames = max(0, self.marker_mutation_frames - 1)
            self.marker_retire_cooldown = max(0, self.marker_retire_cooldown - 1)
        for marker_key, slot in marker_slots.items():
            identity = marker_key[0] if isinstance(marker_key, tuple) else marker_key
            markers_by_slot.setdefault(slot, []).append(identity)
        for slot, remembered in memory.items():
            remembered["markers"] = markers_by_slot.get(slot, [])
        ap = result_action_points(result)
        if player_moved:
            events.append(f"player:{self.last_player}->{player}")
        if player:
            self.last_player = player
        if ap is not None and self.last_ap is not None and ap != self.last_ap:
            events.append(f"ap:{self.last_ap}->{ap}")
        if ap is not None:
            self.last_ap = ap
        return {"floor": self.current_floor, "constructionId": self.current_id,
                "rawConstructionId": raw_id, "locked": bool(active_lock),
                "constructionConflict": conflict, "knownNodes": list(memory.values()),
                "visibleSlots": sorted(visible), "retainedCount": max(0, len(memory) - len(visible)),
                "markerCount": len(marker_slots),
                "markerSlots": {slot: list(ids) for slot, ids in markers_by_slot.items()},
                "player": self.last_player, "actionPoints": self.last_ap,
                "events": events, "rememberedMaps": len(self.maps)}


def memory_panel(layer, snapshot, source_shape):
    if not snapshot or not snapshot.get("constructionId"):
        return layer
    height, width = source_shape[:2]
    canvas = Image.fromarray(layer, "RGBA")
    draw = ImageDraw.Draw(canvas, "RGBA")
    panel_width, panel_height = min(430, width - 24), min(330, height - 92)
    left, top = width - panel_width - 12, 70
    draw.rectangle((left, top, left + panel_width, top + panel_height),
                   fill=(7, 12, 18, 224), outline=(95, 145, 175, 235), width=2)
    construction = next((item for item in helpers.CATALOG
                         if item.get("id") == snapshot["constructionId"]), None)
    title = (f"全局记忆  F{snapshot.get('floor')} · {snapshot['constructionId']}"
             f"{' · 已锁定' if snapshot.get('locked') else ' · 确认中'}")
    draw.text((left + 12, top + 9), title, font=helpers.FONT, fill=(242, 248, 252, 255))
    known = {item["slot"]: item for item in snapshot.get("knownNodes", [])}
    marker_slots = {str(slot): list(ids or []) for slot, ids in (snapshot.get("markerSlots") or {}).items()}
    visible = set(snapshot.get("visibleSlots", []))
    summary = (f"已知 {len(known)} / {len(construction.get('nodes', [])) if construction else '?'} · "
               f"本帧可见 {len(visible)} · 离屏保留 {snapshot.get('retainedCount', 0)} · "
               f"标记 {snapshot.get('markerCount', 0)} · 地图记忆 {snapshot.get('rememberedMaps', 0)}")
    draw.text((left + 12, top + 35), summary, font=helpers.SMALL, fill=(155, 205, 230, 255))
    if snapshot.get("constructionConflict"):
        draw.text((left + 12, top + 54),
                  f"忽略同层候选 {snapshot.get('rawConstructionId')}，保持锁定构造",
                  font=helpers.SMALL, fill=(255, 125, 95, 255))
    if not construction:
        return np.asarray(canvas)
    rows = max(int(item.get("row", 1)) for item in construction.get("nodes", []))
    columns = max(int(item.get("column", 1)) for item in construction.get("nodes", []))
    map_left, map_top = left + 34, top + 82
    map_width, map_height = panel_width - 68, panel_height - 112
    sx = map_width / max(1, columns - 1)
    sy = map_height / max(1, rows - 1)
    points = {item["id"]: (round(map_left + (item["column"] - 1) * sx),
                           round(map_top + (item["row"] - 1) * sy))
              for item in construction.get("nodes", [])}
    for first, second in construction.get("edges", []):
        if first in points and second in points:
            draw.line((*points[first], *points[second]), fill=(60, 115, 145, 190), width=2)
    for item in construction.get("nodes", []):
        point = points[item["id"]]
        slot = f"r{item['row']}c{item['column']}"
        remembered = known.get(slot)
        if remembered:
            fill = (55, 225, 145, 255) if slot in visible else (65, 145, 220, 255)
        else:
            fill = (75, 82, 92, 220)
        radius = 8 if remembered else 5
        draw.ellipse((point[0] - radius, point[1] - radius,
                      point[0] + radius, point[1] + radius), fill=fill,
                     outline=(225, 240, 248, 230), width=1)
        if remembered:
            label = remembered["text"][:5]
            draw.text((point[0], point[1] + 10), label, font=helpers.SMALL,
                      fill=(225, 238, 245, 255), anchor="ma")
            for marker_index, marker_id in enumerate(remembered.get("markers", [])):
                marker_label = marker_id.rsplit("_", 1)[-1]
                badge_x, badge_y = point[0] + 8 + marker_index * 13, point[1] - 9
                draw.ellipse((badge_x - 6, badge_y - 6, badge_x + 6, badge_y + 6),
                             fill=(180, 80, 245, 255), outline=(250, 225, 255, 255), width=1)
                draw.text((badge_x, badge_y), marker_label, font=helpers.SMALL,
                          fill=(255, 255, 255, 255), anchor="mm")
        elif marker_slots.get(slot):
            for marker_index, marker_id in enumerate(marker_slots[slot]):
                badge_x, badge_y = point[0] + 8 + marker_index * 13, point[1] - 9
                draw.ellipse((badge_x - 6, badge_y - 6, badge_x + 6, badge_y + 6),
                             fill=(180, 80, 245, 255), outline=(250, 225, 255, 255), width=1)
                draw.text((badge_x, badge_y), marker_id.rsplit("_", 1)[-1],
                          font=helpers.SMALL, fill=(255, 255, 255, 255), anchor="mm")
        if snapshot.get("player") == slot:
            draw.ellipse((point[0] - 11, point[1] - 11, point[0] + 11, point[1] + 11),
                         outline=(255, 220, 75, 255), width=3)
            draw.text((point[0], point[1] - 17), "玩家", font=helpers.SMALL,
                      fill=(255, 220, 75, 255), anchor="ms")
    if snapshot.get("player"):
        draw.text((left + panel_width - 12, top + panel_height - 12),
                  f"玩家 {snapshot['player']} · AP {snapshot.get('actionPoints') if snapshot.get('actionPoints') is not None else '?'}",
                  font=helpers.SMALL, fill=(255, 220, 75, 255), anchor="rs")
    return np.asarray(canvas)


class LatestFullWorker:
    def __init__(self, cache_key):
        self.cache_key = cache_key
        self.condition = threading.Condition()
        self.pending = None
        self.busy = False
        self.closed = False
        self.results = queue.Queue()
        self.started = self.completed = self.replaced = self.errors = 0
        self.elapsed = []
        self.light_started = self.light_completed = 0
        self.node_light_completed = 0
        self.light_elapsed = []
        self.geometry_started = self.geometry_completed = self.geometry_skipped = 0
        self.geometry_waited = 0
        self.geometry_elapsed = []
        self.pending_construction = None
        self.pending_construction_count = 0
        self.last_result = None
        self.memory = VisualMapMemory()
        self.thread = threading.Thread(target=self.run, name="lcb-authoritative", daemon=True)
        self.thread.start()

    def offer(self, packet):
        with self.condition:
            if self.closed:
                return False
            if self.busy:
                return False
            if self.pending is not None:
                self.replaced += 1
            self.pending = packet
            self.condition.notify()
            return True

    def run(self):
        while True:
            with self.condition:
                while self.pending is None and not self.closed:
                    self.condition.wait()
                if self.closed:
                    return
                packet, self.pending = self.pending, None
                self.busy = True
            self.started += 1
            started = time.perf_counter()
            try:
                probe = packet.get("probe") or {}
                reasons = set(str(item) for item in (probe.get("reasons") or []))
                light_only = bool(self.last_result and reasons and reasons <= {
                    "player-region-change", "action-point-change", "stable-player-and-map",
                    "node-label-change"
                })
                include_nodes = "node-label-change" in reasons
                stage_name = "light-node" if include_nodes else "light" if light_only else "full"
                if light_only:
                    self.light_started += 1
                    result = native.process(light_request(
                        packet["imageData"], self.cache_key,
                        self.last_result.get("constructionRanking"), include_nodes))
                    result = merge_light_result(self.last_result, result)
                    self.light_completed += 1
                    if include_nodes:
                        self.node_light_completed += 1
                    self.light_elapsed.append((time.perf_counter() - started) * 1000)
                elif self.last_result and "major-scene-change" in reasons:
                    # First verify whether the map construction actually
                    # changed.  Many video transitions alter the scene pixels
                    # without changing the underlying route; re-running OCR
                    # for those frames is both expensive and unnecessary.
                    self.geometry_started += 1
                    geometry = native.process(geometry_request(
                        packet["imageData"], self.cache_key))
                    geometry_elapsed = (time.perf_counter() - started) * 1000
                    self.geometry_completed += 1
                    self.geometry_elapsed.append(geometry_elapsed)
                    candidate = ((geometry.get("constructionRanking") or {}).get("candidates") or [{}])[0]
                    previous = ((self.last_result.get("constructionRanking") or {}).get("candidates") or [{}])[0]
                    candidate_id = candidate.get("id")
                    previous_id = previous.get("id") or self.memory.current_id
                    # Geometry-only requests intentionally omit node OCR, so
                    # mapPresence is normally false (it requires semantic
                    # corroboration).  The construction rank itself is the
                    # evidence needed at this stage; requiring mapPresence
                    # here would force every same-map transition back through
                    # the expensive full recognizer.
                    candidate_score = float(candidate.get("score") or 0.0)
                    candidate_accepted = candidate_score >= 0.72
                    same_construction = bool(candidate_id and previous_id and candidate_id == previous_id)
                    # Once a floor/construction is locked, a low-scoring
                    # different top-1 during a fade, crop, or modal overlay
                    # is not enough evidence for a map transition.  Keep the
                    # authoritative memory and require a strong new geometry
                    # score before paying for full OCR.  A real new floor
                    # normally remains above this score because its grid and
                    # road layout are visible together.
                    if (not same_construction and candidate_score < 0.90
                            and self.memory.current_id):
                        same_construction = True
                        candidate_id = previous_id
                    if same_construction and candidate_accepted:
                        self.pending_construction = None
                        self.pending_construction_count = 0
                        result = copy.deepcopy(self.last_result)
                        result["diagnostics"] = {
                            **(result.get("diagnostics") or {}),
                            "stage": "geometry-reused-map",
                            "geometryTimings": geometry.get("timings") or {},
                            "geometryConstruction": candidate_id,
                        }
                        self.geometry_skipped += 1
                        stage_name = "geometry-reused"
                    else:
                        # Do not switch maps on one transitional geometry
                        # sample. Require two separated observations of the
                        # same strong new construction before full OCR.
                        if candidate_id and candidate_score >= 0.90:
                            if candidate_id == self.pending_construction:
                                self.pending_construction_count += 1
                            else:
                                self.pending_construction = candidate_id
                                self.pending_construction_count = 1
                        if self.pending_construction_count < 2:
                            self.geometry_waited += 1
                            result = copy.deepcopy(self.last_result)
                            result["diagnostics"] = {
                                **(result.get("diagnostics") or {}),
                                "stage": "geometry-wait",
                                "geometryConstruction": candidate_id,
                                "geometryScore": round(candidate_score, 4),
                            }
                            stage_name = "geometry-wait"
                        else:
                            result = native.process(full_request(
                                packet["imageData"], self.cache_key,
                                self.memory.request_lock()))
                            self.elapsed.append((time.perf_counter() - started) * 1000)
                            self.pending_construction = None
                            self.pending_construction_count = 0
                else:
                    result = native.process(full_request(packet["imageData"], self.cache_key,
                                                         self.memory.request_lock()))
                    self.elapsed.append((time.perf_counter() - started) * 1000)
                self.last_result = copy.deepcopy(result)
                elapsed = (time.perf_counter() - started) * 1000
                memory = self.memory.observe(result)
                self.completed += 1
                self.results.put({**packet, "result": result, "memory": memory,
                                  "stage": stage_name,
                                  "wallMs": round(elapsed, 2),
                                  "endToEndMs": round((time.perf_counter() - packet["offeredAt"]) * 1000, 2)})
            except Exception as error:
                self.errors += 1
                self.results.put({**packet, "error": str(error)})
            finally:
                with self.condition:
                    self.busy = False

    def close(self):
        with self.condition:
            self.closed = True
            self.pending = None
            self.condition.notify_all()
        self.thread.join(timeout=15)


def stats(values):
    return helpers.timing_summary(values)


def process_clip(path, output_dir, crop, discovery_seconds=3.0, gate_fps=15,
                 max_seconds=0, render_fps=15):
    capture = cv2.VideoCapture(str(path))
    if not capture.isOpened():
        raise RuntimeError(f"cannot open {path}")
    fps = float(capture.get(cv2.CAP_PROP_FPS) or 30)
    width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH))
    height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
    duration = int(capture.get(cv2.CAP_PROP_FRAME_COUNT)) / fps
    if max_seconds:
        duration = min(duration, max_seconds)
    output_dir.mkdir(parents=True, exist_ok=True)
    silent = output_dir / f".{path.stem}-silent.mp4"
    target = output_dir / f"{path.stem}-adaptive-annotated.mp4"
    output_fps = min(fps, max(1.0, float(render_fps)))
    writer = cv2.VideoWriter(str(silent), cv2.VideoWriter_fourcc(*"mp4v"), output_fps, (width, height))
    worker = LatestFullWorker(f"adaptive:{path.stem}")
    frame_index = gate_frames = gate_skips = non_map_skips = full_triggers = 0
    overlay_frames = rendered_overlay_frames = accepted_results = 0
    gate_ms, encode_ms, freshness_ms, end_to_end_ms, timeline = [], [], [], [], []
    gate_reasons = Counter()
    latest = latest_accepted = layer = None
    best = {}
    last_discovery_media = -discovery_seconds
    last_full_media = -discovery_seconds
    next_gate_media = 0.0
    next_render_media = 0.0
    rendered_frames = 0
    latest_probe = None
    wall_started = time.perf_counter()
    cpu_started = time.process_time()
    playback_wall = 0.0
    try:
        while frame_index / fps < duration:
            ok, frame = capture.read()
            if not ok:
                break
            media = frame_index / fps
            delay = wall_started + media - time.perf_counter()
            if delay > 0:
                time.sleep(delay)
            while True:
                try:
                    update = worker.results.get_nowait()
                except queue.Empty:
                    break
                if update.get("result"):
                    latest = update
                    end_to_end_ms.append(update["endToEndMs"])
                    presence = update["result"].get("mapPresence") or {}
                    if presence.get("accepted"):
                        accepted_results += 1
                        latest_accepted = update
                        layer, best = helpers.build_evidence_layer(frame.shape, crop, update["result"], update.get("memory"))
                        layer = memory_panel(layer, update.get("memory"), frame.shape)
                    timeline.append({"displayMediaSeconds": round(media, 3),
                                     "sourceMediaSeconds": round(update["mediaSeconds"], 3),
                                     "fullMs": update["wallMs"],
                                     "endToEndMs": update["endToEndMs"],
                                     "accepted": bool(presence.get("accepted")),
                                     "construction": update.get("memory", {}).get("constructionId") or best.get("id"),
                                     "rawConstruction": update.get("memory", {}).get("rawConstructionId"),
                                     "constructionLocked": update.get("memory", {}).get("locked", False),
                                     "knownNodes": len(update.get("memory", {}).get("knownNodes", [])),
                                     "retainedNodes": update.get("memory", {}).get("retainedCount", 0),
                                     "player": update.get("memory", {}).get("player"),
                                     "playerNodeSemantic": next((str(item.get("text") or "")
                                                                  for item in (update.get("result", {}).get("results") or [])
                                                                  if str(item.get("id") or "") == f"node:{update.get('memory', {}).get('player', '')}"), None),
                                     "actionPoints": update.get("memory", {}).get("actionPoints"),
                                     "markerCount": update.get("memory", {}).get("markerCount", 0),
                                     "markerSlots": update.get("memory", {}).get("markerSlots", {}),
                                     "events": update.get("memory", {}).get("events", [])})
            if media + 1e-6 >= next_gate_media:
                normalized = helpers.normalize_game(frame, crop)
                encode_started = time.perf_counter()
                image_data = encode_frame(normalized)
                encode_ms.append((time.perf_counter() - encode_started) * 1000)
                probe_started = time.perf_counter()
                probe = native.process({"imageDataUrl": image_data, "normalizeFrame": False,
                                        "fastFrameProbe": True,
                                        "staticCacheKey": worker.cache_key})
                latest_probe = probe
                gate_ms.append((time.perf_counter() - probe_started) * 1000)
                gate_reasons.update(probe.get("reasons") or ["unspecified"])
                gate_frames += 1
                slow_due = (probe.get("recommendedAction") == "slow-probe"
                            and media - last_discovery_media >= discovery_seconds)
                reasons = set(str(item) for item in (probe.get("reasons") or []))
                # A scene transition can emit dozens of similar probes while
                # an animation or modal panel is on screen.  Keep the newest
                # packet in the single-slot worker, but do not start another
                # expensive full pass until the scene has had time to settle.
                if "major-scene-change" in reasons:
                    cooldown = 1.50
                elif "node-label-change" in reasons:
                    cooldown = 0.90
                elif "player-region-change" in reasons or "action-point-change" in reasons:
                    cooldown = 0.20
                else:
                    cooldown = 0.75 if probe.get("recommendedAction") == "full" else 0.2
                recognition_due = (probe.get("shouldRecognize")
                                   and media - last_full_media >= cooldown)
                if recognition_due or slow_due:
                    offered = worker.offer({"frameIndex": frame_index, "mediaSeconds": media,
                                           "imageData": image_data, "offeredAt": time.perf_counter(),
                                           "probe": probe})
                    if offered:
                        full_triggers += 1
                        last_full_media = media
                        last_discovery_media = media
                    else:
                        gate_skips += 1
                else:
                    gate_skips += 1
                    if probe.get("recommendedAction") == "slow-probe":
                        non_map_skips += 1
                next_gate_media += 1 / max(1, gate_fps)
            if latest:
                evidence = latest_accepted or latest
                age = max(0.0, media - evidence["mediaSeconds"])
                freshness_ms.append(age * 1000)
                presence = latest["result"].get("mapPresence") or {}
                status = "地图已确认" if presence.get("accepted") else "当前帧已忽略，保留上次地图"
                memory = evidence.get("memory") or {}
                first = (f"ADAPTIVE {media:06.2f}s / {duration:06.2f}s  {status}  "
                         f"构造 {memory.get('constructionId') or best.get('id') or '?'}"
                         f"{'（锁定）' if memory.get('locked') else ''}")
                second = (f"输入 {fps:.2f} FPS · 快检 {gate_frames} 跳过 {gate_skips} · "
                          f"完整 {worker.completed} · 结果年龄 {age:.2f}s · "
                          f"全局已知 {len(memory.get('knownNodes', []))} / 离屏 {memory.get('retainedCount', 0)} · "
                          f"gate {(gate_ms[-1] if gate_ms else 0):.0f}ms / full {latest.get('wallMs', 0):.0f}ms")
            else:
                first = f"ADAPTIVE {media:06.2f}s / {duration:06.2f}s  等待首个可信结果"
                second = f"输入 {fps:.2f} FPS · 快检 {gate_frames} · 完整 {worker.completed}"
            if layer is not None:
                overlay_frames += 1
            # The source stream can be 30/60 FPS while the live annotation is
            # stateful and does not need a new rasterized overlay on every
            # frame.  Keep the video at real-time duration but emit only the
            # requested display cadence; skipped source frames are discarded
            # while the latest recognition result remains available.
            if media + 1e-6 >= next_render_media:
                writer.write(helpers.composite_frame(frame, layer, (first, second)))
                rendered_frames += 1
                rendered_overlay_frames += int(layer is not None)
                next_render_media += 1.0 / output_fps
            frame_index += 1
        playback_wall = time.perf_counter() - wall_started
    finally:
        capture.release()
        writer.release()
        worker.close()
    cpu_seconds = time.process_time() - cpu_started
    helpers.mux_audio(silent, path, target)
    silent.unlink(missing_ok=True)
    delivered = frame_index / fps
    report = {
        "input": str(path), "output": str(target), "sourceFps": fps,
        "renderFps": round(output_fps, 3), "renderedFrames": rendered_frames,
        "sourceDurationSeconds": round(delivered, 3), "framesDelivered": frame_index,
        "wallSeconds": round(playback_wall, 3),
        "playbackSpeed": round(delivered / playback_wall, 4),
        "gate": {"targetFps": gate_fps, "frames": gate_frames, "coveragePercent": round(100 * gate_frames / max(1, frame_index), 2),
                 "skipped": gate_skips, "skipPercent": round(100 * gate_skips / max(1, gate_frames), 2),
                 "nonMapSkipped": non_map_skips, "timing": stats(gate_ms),
                 "encodeTiming": stats(encode_ms), "reasonCounts": dict(gate_reasons)},
        "authoritative": {"triggers": full_triggers, "started": worker.started,
                          "completed": worker.completed, "pendingReplaced": worker.replaced,
                          "errors": worker.errors,
                          "coveragePercent": round(100 * worker.completed / max(1, frame_index), 2),
                          "effectiveFps": round(worker.completed / max(.001, delivered), 3),
                          "acceptedResults": accepted_results, "timing": stats(worker.elapsed),
                          "fullStages": len(worker.elapsed),
                          "lightStages": worker.light_completed,
                          "nodeLightStages": worker.node_light_completed,
                          "lightTiming": stats(worker.light_elapsed),
                          "geometryStages": worker.geometry_completed,
                          "geometryReused": worker.geometry_skipped,
                          "geometryWaited": worker.geometry_waited,
                          "geometryTiming": stats(worker.geometry_elapsed),
                          "endToEndTiming": stats(end_to_end_ms)},
        "overlay": {"frames": overlay_frames,
                    "coveragePercent": round(100 * overlay_frames / max(1, frame_index), 2),
                    "renderedFrames": rendered_overlay_frames,
                    "renderedCoveragePercent": round(100 * rendered_overlay_frames / max(1, rendered_frames), 2),
                    "freshnessTiming": stats(freshness_ms)},
        "cpu": {"processCpuSeconds": round(cpu_seconds, 3),
                "averageCoreEquivalentPercent": round(100 * cpu_seconds / max(.001, playback_wall), 2),
                "logicalCpuNormalizedPercent": round(100 * cpu_seconds / max(.001, playback_wall)
                                                     / max(1, os.cpu_count() or 1), 2)},
        "timeline": timeline,
    }
    (output_dir / f"{path.stem}-adaptive-report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


def write_index(reports, path):
    cards = []
    for item in reports:
        timeline = item.get("timeline") or []
        maximum_known = max((int(event.get("knownNodes") or 0) for event in timeline), default=0)
        maximum_retained = max((int(event.get("retainedNodes") or 0) for event in timeline), default=0)
        flattened_events = [event for row in timeline for event in (row.get("events") or [])]
        player_events = sum(event.startswith("player:") for event in flattened_events)
        action_events = sum(event.startswith("ap:") for event in flattened_events)
        floor_events = sum(event.startswith("floor:") for event in flattened_events)
        final_construction = next((row.get("construction") for row in reversed(timeline)
                                   if row.get("construction")), "?")
        cards.append(f"""<article><h2>{html.escape(Path(item['input']).name)}</h2>
        <p>快检跳过 {item['gate']['skipPercent']:.1f}% · 完整覆盖 {item['authoritative']['coveragePercent']:.1f}%
        ({item['authoritative']['effectiveFps']:.2f} FPS) · 输出 {item.get('renderFps', 0):.1f} FPS ·
        标注覆盖 {item['overlay'].get('renderedCoveragePercent', item['overlay']['coveragePercent']):.1f}% ·
        gate P50/P95 {item['gate']['timing']['p50Ms']:.1f}/{item['gate']['timing']['p95Ms']:.1f}ms ·
        full P50/P95 {item['authoritative']['timing']['p50Ms']:.1f}/{item['authoritative']['timing']['p95Ms']:.1f}ms ·
        构造预检 {item['authoritative'].get('geometryReused', 0)}/{item['authoritative'].get('geometryStages', 0)} 次复用 ·
        等待确认 {item['authoritative'].get('geometryWaited', 0)} 次 ·
        CPU {item['cpu']['averageCoreEquivalentPercent']:.1f}% 单核等效</p>
        <p class="memory">最终构造 {html.escape(str(final_construction))} · 全局记忆最多 {maximum_known} 个节点 ·
        同一帧最多离屏保留 {maximum_retained} 个 · 玩家移动 {player_events} 次 ·
        行动力变化 {action_events} 次 · 换层确认 {floor_events} 次</p>
        <video controls preload="metadata" src="{html.escape(Path(item['output']).name)}"></video></article>""")
    path.write_text("""<!doctype html><meta charset="utf-8"><title>自适应直播识别</title>
    <style>body{margin:0;background:#10151a;color:#e8eef3;font:14px 'Microsoft YaHei',sans-serif}
    main{max-width:1320px;margin:auto;padding:24px}article{margin:0 0 38px;border-top:1px solid #40505c;padding-top:12px}
    h1{font-size:24px}h2{font-size:18px}p{color:#b8c5cf}.memory{color:#85d8f6}
    video{display:block;width:100%;background:#000}</style>
    <main><h1>快速帧门控 + 单次权威识别</h1><p>每个输入帧先快检；稳定帧跳过，变化帧只调用一次完整识别，队列只保留最新帧。右上角全局记忆中，绿色为本帧可见，蓝色为离屏保留，灰色为尚未确认。</p>"""
                    + "".join(cards) + "</main>", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("clips", nargs="+", type=Path)
    parser.add_argument("--output", type=Path,
                        default=ROOT.parent / "视频" / "切片" / "adaptive-live-annotations")
    parser.add_argument("--content-crop", default="0.008,0.014,0.875,0.889")
    parser.add_argument("--discovery-seconds", type=float, default=3.0)
    parser.add_argument("--gate-fps", type=float, default=4,
                        help="fast gate sampling rate; stable source frames are discarded")
    parser.add_argument("--max-seconds", type=float, default=0)
    parser.add_argument("--render-fps", type=float, default=15,
                        help="output/live display cadence; source frames between ticks are discarded")
    args = parser.parse_args()
    crop = tuple(float(value) for value in args.content_crop.split(","))
    reports = [process_clip(item.resolve(), args.output, crop, args.discovery_seconds,
                            args.gate_fps, args.max_seconds, args.render_fps)
               for item in args.clips]
    summary = {"schemaVersion": "lcb-adaptive-live@1", "reports": reports}
    (args.output / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    write_index(reports, args.output / "index.html")
    print(json.dumps({"summary": str(args.output / "summary.json"), "reports": reports},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

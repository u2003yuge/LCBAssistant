"""Convert the fixed Black Flow template CSV into a browser-friendly JSON catalog.

Usage (paths are intentionally relative to this project directory):
    python tools/import_map_templates.py ../pre/template.csv config/map-constructions.json
"""

from __future__ import annotations

import csv
import json
import re
import sys
from pathlib import Path


FLOOR_SHAPES = {
    1: (3, 5, 3),
    2: (4, 5, 10),
    3: (5, 7, 10),
    4: (5, 8, 10),
    5: (5, 10, 10),
    6: (5, 6, 1),
}
TYPE_NAMES = {1: "empty", 2: "final", 3: "battle"}
HEADER_RE = re.compile(r"^(?P<floor>[1-6])(?P<construction>[a-j])$")


def _read_grid(path: Path) -> list[list[str]]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        rows = [row for row in csv.reader(handle)]
    width = max((len(row) for row in rows), default=0)
    return [row + [""] * (width - len(row)) for row in rows]


def _cell(grid: list[list[str]], row: int, column: int) -> str:
    if row < 0 or row >= len(grid) or column < 0 or column >= len(grid[row]):
        return ""
    return grid[row][column].strip()


def _parse_construction(grid: list[list[str]], floor: int, slot: int) -> dict | None:
    row_offset = (floor - 1) * 16
    column_offset = slot * 16
    header = _cell(grid, row_offset, column_offset)
    match = HEADER_RE.match(header)
    if not match:
        return None
    rows, columns, _ = FLOOR_SHAPES[floor]
    # The source marks 5a as a 5x9 playable grid inside a 5x10 storage block.
    if floor == 5 and match.group("construction") == "a":
        columns = 9
    start_row = int(_cell(grid, row_offset, column_offset + 1) or 1)
    start_column = int(_cell(grid, row_offset, column_offset + 2) or 1)
    nodes: list[dict] = []
    node_ids: set[str] = set()
    for row in range(1, rows + 1):
        for column in range(1, columns + 1):
            raw = _cell(grid, row_offset + row, column_offset + column)
            value = int(raw or 0)
            type_code = (value >> 4) & 0xF
            if type_code == 0:
                continue
            node_id = f"f{floor}-r{row}-c{column}"
            node_ids.add(node_id)
            nodes.append(
                {
                    "id": node_id,
                    "row": row,
                    "column": column,
                    "type": TYPE_NAMES.get(type_code, "unknown"),
                    "typeCode": type_code,
                    "links": value & 0xF,
                }
            )
    edges: list[list[str]] = []
    seen: set[tuple[str, str]] = set()
    directions = ((8, 1, 0), (4, 0, -1), (2, 0, 1), (1, -1, 0))
    for node in nodes:
        for mask, row_delta, column_delta in directions:
            if not node["links"] & mask:
                continue
            target_id = f"f{floor}-r{node['row'] + row_delta}-c{node['column'] + column_delta}"
            if target_id not in node_ids:
                continue
            edge = tuple(sorted((node["id"], target_id)))
            if edge not in seen:
                seen.add(edge)
                edges.append(list(edge))
    return {
        "id": f"{floor}{match.group('construction')}",
        "floor": floor,
        "construction": match.group("construction"),
        "rows": rows,
        "columns": columns,
        "start": f"f{floor}-r{start_row}-c{start_column}",
        "startRow": start_row,
        "startColumn": start_column,
        "nodes": nodes,
        "edges": edges,
    }


def convert(source: Path) -> dict:
    grid = _read_grid(source)
    constructions: list[dict] = []
    for floor, (_, _, count) in FLOOR_SHAPES.items():
        for slot in range(count):
            item = _parse_construction(grid, floor, slot)
            if item:
                constructions.append(item)
    by_floor = {str(floor): [] for floor in FLOOR_SHAPES}
    for item in constructions:
        by_floor[str(item["floor"])].append(item["id"])
    return {
        "schemaVersion": "map-constructions.v1",
        "source": "../pre/template.csv",
        "encoding": {
            "type": "high_nibble",
            "links": {"down": 8, "left": 4, "right": 2, "up": 1},
        },
        "floors": [
            {"id": floor, "roman": "I II III IV V VI".split()[floor - 1], "constructions": by_floor[str(floor)]}
            for floor in FLOOR_SHAPES
        ],
        "constructions": constructions,
    }


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    source, destination = map(Path, sys.argv[1:])
    catalog = convert(source)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {len(catalog['constructions'])} constructions to {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

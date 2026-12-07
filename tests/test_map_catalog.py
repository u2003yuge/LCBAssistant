import json
import unittest
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]


class MapCatalogTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with (PROJECT_ROOT / "config" / "map-constructions.json").open(encoding="utf-8") as handle:
            cls.catalog = json.load(handle)

    def test_floor_construction_counts_match_source_layout(self):
        self.assertEqual(
            [(floor["id"], len(floor["constructions"])) for floor in self.catalog["floors"]],
            [(1, 3), (2, 10), (3, 10), (4, 10), (5, 10), (6, 2)],
        )

    def test_every_floor_construction_has_a_map_definition(self):
        construction_ids = {construction["id"] for construction in self.catalog["constructions"]}
        for floor in self.catalog["floors"]:
            for construction_id in floor["constructions"]:
                self.assertIn(construction_id, construction_ids)

    def test_starts_and_edges_reference_valid_nodes(self):
        for construction in self.catalog["constructions"]:
            node_ids = {node["id"] for node in construction["nodes"]}
            self.assertIn(construction["start"], node_ids, construction["id"])
            self.assertEqual(len(construction["edges"]), len({tuple(edge) for edge in construction["edges"]}))
            for edge in construction["edges"]:
                self.assertEqual(len(edge), 2)
                self.assertTrue(set(edge) <= node_ids, construction["id"])

    def test_node_type_and_link_encoding_is_preserved(self):
        allowed_types = {1, 2, 3}
        for construction in self.catalog["constructions"]:
            for node in construction["nodes"]:
                self.assertIn(node["typeCode"], allowed_types)
                self.assertEqual(node["type"], {1: "empty", 2: "final", 3: "battle"}[node["typeCode"]])
                self.assertGreaterEqual(node["links"], 0)
                self.assertLessEqual(node["links"], 15)

    def test_directional_links_match_declared_edges(self):
        direction_bits = {(0, -1): 4, (0, 1): 2, (-1, 0): 1, (1, 0): 8}
        for construction in self.catalog["constructions"]:
            nodes = {node["id"]: node for node in construction["nodes"]}
            encoded = {node_id: 0 for node_id in nodes}
            for first_id, second_id in construction["edges"]:
                first = nodes[first_id]
                second = nodes[second_id]
                delta = (second["row"] - first["row"], second["column"] - first["column"])
                self.assertIn(delta, direction_bits, construction["id"])
                encoded[first_id] |= direction_bits[delta]
                encoded[second_id] |= direction_bits[(-delta[0], -delta[1])]
            for node in construction["nodes"]:
                self.assertEqual(node["links"], encoded[node["id"]], f"{construction['id']} {node['id']}")

    def test_sixth_floor_variant_is_named_and_matches_the_new_map_shape(self):
        construction = next(item for item in self.catalog["constructions"] if item["id"] == "6b")
        self.assertEqual(construction["name"], "盲目者所见")
        self.assertEqual((construction["rows"], construction["columns"]), (4, 5))
        self.assertIn("f6-r2-c3", {node["id"] for node in construction["nodes"]})

    def test_sixth_floor_boss_slot_is_fixed(self):
        construction = next(item for item in self.catalog["constructions"] if item["id"] == "6b")
        boss = next(node for node in construction["nodes"] if node["id"] == "f6-r2-c3")
        self.assertEqual(boss["semanticType"], "battle_boss")
        self.assertEqual(boss["displayName"], "险路恶敌")
        self.assertEqual(boss["fixedSemantic"]["assetKey"], "battleBossShchmr")

    def test_sixth_floor_hounds_have_cross_island_passages(self):
        construction = next(item for item in self.catalog["constructions"] if item["id"] == "6b")
        passages = {tuple(edge) for edge in construction["hunterPassages"]}
        self.assertEqual(
            passages,
            {
                ("f6-r3-c2", "f6-r1-c2"),
                ("f6-r3-c4", "f6-r1-c4"),
            },
        )
        adjacency = {node["id"]: set() for node in construction["nodes"]}
        for first, second in [*construction["edges"], *construction["hunterPassages"]]:
            adjacency[first].add(second)
            adjacency[second].add(first)
        for start in construction["protoSpawnNodes"]:
            seen = {start}
            queue = [start]
            while queue:
                current = queue.pop(0)
                for neighbor in adjacency[current]:
                    if neighbor not in seen:
                        seen.add(neighbor)
                        queue.append(neighbor)
            self.assertTrue(
                set(construction["protoSpawnNodes"]).issubset(seen),
                f"{start} cannot reach every sixth-floor island",
            )


if __name__ == "__main__":
    unittest.main()

import copy
import io
import json
import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest import mock

from collector import characters, util
from collector.nexon import NexonError, NexonQuotaError


class ShapeTest(unittest.TestCase):
    def test_nested_structure_contains_types_only(self):
        raw = {"ocid": "secret-ocid", "name": "비공개 이름", "count": 8765,
               "rate": 12.34, "enabled": True, "missing": None,
               "nested": {"items": [{"label": "비공개 항목"}, {"ignored": "secret"}]},
               "empty": [], "object": {}, "scalars": ["secret-scalar", 99]}
        original = copy.deepcopy(raw)
        result = characters.shape(raw)
        self.assertEqual(result, {
            "ocid": "str", "name": "str", "count": "int", "rate": "float",
            "enabled": "bool", "missing": "null",
            "nested": {"items": {"_list_len": 2, "_item": [{"label": "str"}]}},
            "empty": {"_list_len": 0, "_item": []}, "object": {},
            "scalars": {"_list_len": 2, "_item": ["str"]},
        })
        encoded = json.dumps(result, ensure_ascii=False)
        for value in ("secret-ocid", "비공개 이름", "비공개 항목", "secret-scalar", "8765", "12.34"):
            self.assertNotIn(value, encoded)
        self.assertEqual(raw, original)
        self.assertEqual(characters.shape(None), "null")

    def test_depth_limit(self):
        self.assertEqual(characters.shape({"a": {"b": "secret"}}, max_depth=1),
                         {"a": {"b": "..."}})
        self.assertEqual(characters.shape([["secret"]], max_depth=1),
                         {"_list_len": 1, "_item": [{"_list_len": 1, "_item": ["..."]}]})
        self.assertEqual(characters.shape("secret", depth=5), "...")
        self.assertEqual(characters.shape("secret", depth=4), "str")


class SlimTest(unittest.TestCase):
    def test_item_presets_share_current_item_format(self):
        items = [
            {**{k: f"value-{k}" for k in characters.ITEM_KEYS},
             "item_base_option": {"base_equipment_level": 200}, "unused": "drop"},
            {"item_name": "장비", "item_base_option": None},
            {"item_name": "기본 옵션 없는 장비"},
        ]
        raw = {"item": {"item_equipment": items, "preset_no": 2,
                        **{f"item_equipment_preset_{i}": [item]
                           for i, item in enumerate(items, 1)}}}
        original = copy.deepcopy(raw)
        result = characters.slim(raw)
        expected = [
            {**{k: item.get(k) for k in characters.ITEM_KEYS}, "item_level": level, "add_option": None,
             "starforce_option": None, "base_attack": base, "etc_attack": None}
            for item, level, base in zip(items, [200, None, None], [{}, None, None])
        ]
        self.assertEqual(result["item"], expected)
        self.assertEqual(result["item_presets"], [[item] for item in expected])
        self.assertEqual(result["item_preset_no"], 2)
        self.assertEqual(raw, original)

    def test_add_option_keeps_only_nonzero_numbers(self):
        zero = {**{k: "0" for k in characters.ADD_OPTION_KEYS}, "equipment_level_decrease": 0}
        cases = [
            ({**zero, "int": "48", "magic_power": "5", "all_stat": "6", "unused": "9"},
             {"int": 48, "magic_power": 5, "all_stat": 6}),
            ({**zero, "max_hp": "3,150", "equipment_level_decrease": 15},
             {"max_hp": 3150, "equipment_level_decrease": 15}),
            ({"str": None, "dex": "", "luk": "12"}, {"luk": 12}),
            (zero, {}), ({}, {}), (None, None),
        ]
        items = [{"item_name": "장비", "item_add_option": option} for option, _ in cases]
        result = characters.slim({"item": {"item_equipment": items, "item_equipment_preset_1": items}})
        expected = [option for _, option in cases]
        self.assertEqual([it["add_option"] for it in result["item"]], expected)
        self.assertEqual([it["add_option"] for it in result["item_presets"][0]], expected)

    def test_starforce_option_and_base_attack_keep_only_nonzero_numbers(self):
        items = [
            {"item_name": "무기",
             "item_starforce_option": {"str": "150", "dex": "150", "int": "150", "luk": "150", "max_hp": "255",
                                       "attack_power": "200", "magic_power": "0", "speed": "0"},
             "item_base_option": {"base_equipment_level": 200, "attack_power": "0", "magic_power": "264",
                                  "int": "100"},
             "item_etc_option": {"str": "0", "attack_power": "0", "magic_power": "72"}},
            {"item_name": "0성 장비", "item_starforce_option": {"str": "0", "attack_power": "0"},
             "item_base_option": {"base_equipment_level": 0}},
            {"item_name": "정보 없음", "item_starforce_option": None},
        ]
        result = characters.slim({"item": {"item_equipment": items, "item_equipment_preset_1": items}})
        sf = [{"str": 150, "dex": 150, "int": 150, "luk": 150, "attack_power": 200}, {}, None]
        base = [{"magic_power": 264}, {}, None]
        etc = [{"magic_power": 72}, None, None]
        for got in (result["item"], result["item_presets"][0]):
            self.assertEqual([it["starforce_option"] for it in got], sf)
            self.assertEqual([it["base_attack"] for it in got], base)
            self.assertEqual([it["etc_attack"] for it in got], etc)

    def test_symbol_stat_is_the_largest_stat_or_none(self):
        raw = {"symbol": {"symbol": [
            {"symbol_name": "아케인심볼 : 모라스", "symbol_level": 20, "symbol_str": "0", "symbol_dex": "0",
             "symbol_int": "2200", "symbol_luk": "0"},
            {"symbol_name": "어센틱심볼 : 세르니움", "symbol_level": 8, "symbol_int": "1,900"},
            {"symbol_name": "응답에 스탯 없음", "symbol_level": 1},
            {"symbol_name": "빈 값", "symbol_str": None, "symbol_int": ""},
        ]}}
        self.assertEqual([s["symbol_stat"] for s in characters.slim(raw)["symbol"]], [2200, 1900, None, None])

    def test_ability_presets_keep_current_grade_and_lines(self):
        raw = {"ability": {
            "ability_grade": "레전드리",
            "ability_info": [{"ability_value": "현재 옵션", "ability_no": "1"}],
            "preset_no": 3,
            **{f"ability_preset_{i}": {
                "ability_preset_grade": f"등급{i}",
                "ability_info": [{"ability_value": f"옵션{i}", "ability_no": "1"},
                                 {"ability_value": "두 번째 옵션"}],
            } for i in range(1, 4)},
        }}
        self.assertEqual(characters.slim(raw)["ability"], {
            "grade": "레전드리", "lines": ["현재 옵션"], "preset_no": 3,
            "presets": [{"grade": f"등급{i}", "lines": [f"옵션{i}", "두 번째 옵션"]}
                        for i in range(1, 4)],
        })

    def test_hyper_stat_presets_filter_unused_lines(self):
        for preset_no in (2, "2"):
            with self.subTest(preset_no=preset_no):
                raw = {"hyper_stat": {
                    "use_preset_no": preset_no,
                    **{f"hyper_stat_preset_{i}": [
                        {"stat_type": f"능력치{i}", "stat_point": 10,
                         "stat_level": i, "stat_increase": f"증가량{i}"},
                        {"stat_type": "미사용", "stat_level": 0},
                        {"stat_type": "레벨 누락"},
                    ] for i in range(1, 4)},
                }}
                self.assertEqual(characters.slim(raw)["hyper_stat"], {
                    "preset_no": 2,
                    "presets": [[{"stat_type": f"능력치{i}", "stat_level": i,
                                  "stat_increase": f"증가량{i}"}]
                                for i in range(1, 4)],
                    "remain_points": [None, None, None],
                })

    def test_hyper_stat_remain_points(self):
        raw = {"hyper_stat": {
            "use_preset_no": "1",
            "hyper_stat_preset_1": [], "hyper_stat_preset_1_remain_point": 18,
            "hyper_stat_preset_2": [], "hyper_stat_preset_2_remain_point": "1,466",
            "hyper_stat_preset_3": [], "hyper_stat_preset_3_remain_point": "x",
        }}
        self.assertEqual(characters.slim(raw)["hyper_stat"]["remain_points"], [18, 1466, None])

    def test_null_and_missing_preset_fields(self):
        for fields in ({}, {
            "item_equipment_preset_1": None, "item_equipment_preset_2": None,
            "item_equipment_preset_3": None,
            "ability_preset_1": None, "ability_preset_2": None, "ability_preset_3": None,
            "hyper_stat_preset_1": None, "hyper_stat_preset_2": None,
            "hyper_stat_preset_3": None,
        }):
            with self.subTest(fields=fields):
                result = characters.slim({"item": fields, "ability": fields,
                                          "hyper_stat": fields})
                self.assertEqual(result["item"], [])
                self.assertEqual(result["item_presets"], [[], [], []])
                self.assertIsNone(result["item_preset_no"])
                self.assertEqual(result["ability"], {
                    "grade": None, "lines": [], "presets": [None, None, None],
                    "preset_no": None,
                })
                self.assertEqual(result["hyper_stat"], {
                    "preset_no": None, "presets": [[], [], []],
                    "remain_points": [None, None, None],
                })

    def test_missing_hyper_stat_key_is_omitted(self):
        self.assertNotIn("hyper_stat", characters.slim({}))

    def test_null_hyper_stat_response(self):
        self.assertEqual(characters.slim({"hyper_stat": None})["hyper_stat"], {
            "preset_no": None, "presets": [[], [], []], "remain_points": [None, None, None],
        })

    def test_invalid_hyper_stat_preset_number(self):
        result = characters.slim({"hyper_stat": {"use_preset_no": "invalid"}})
        self.assertIsNone(result["hyper_stat"]["preset_no"])

    def test_empty_ability_preset_is_present(self):
        result = characters.slim({"ability": {"ability_preset_1": {},
                                              "ability_preset_2": {"ability_info": None}}})
        self.assertEqual(result["ability"]["presets"], [
            {"grade": None, "lines": []}, {"grade": None, "lines": []}, None,
        ])

    def test_endpoint_groups(self):
        self.assertEqual(set(characters.EVERY_RUN), {"basic", "stat", "item", "ability", "hyper_stat"})
        self.assertEqual(len(characters.DAILY), 9)
        self.assertEqual(len(characters.ACCOUNT), 5)
        self.assertNotIn("union", characters.DAILY)
        # 프리셋 3종은 매 실행 받으므로 하루 1회 목록에는 없고, 경로는 ENDPOINTS로 찾는다
        self.assertEqual(characters.PRESET_KEYS, ("item", "ability", "hyper_stat"))
        for key in characters.PRESET_KEYS:
            self.assertNotIn(key, characters.DAILY)
            self.assertEqual(characters.ENDPOINTS[key], characters.EVERY_RUN[key])
        self.assertEqual(set(characters.ENDPOINTS), set(characters.EVERY_RUN) | set(characters.DAILY))


class PickTargetsTest(unittest.TestCase):
    def roster(self):
        def entry(name, world, level):
            return {"ocid": f"ocid-{name}", "character_name": name, "world_name": world,
                    "character_class": "직업", "character_level": level}
        # fetch_roster처럼 레벨 내림차순
        return [entry("본캐", "스카니아", 290), entry("부캐", "루나", 280), entry("챌캐A", "챌린저스1", 265),
                entry("챌캐B", "챌린저스2", 270), entry("저렙", "스카니아", 100)]

    def names(self, targets):
        return [t["character_name"] for t in targets]

    def test_without_flag_or_with_false_keeps_existing_selection(self):
        for cfg in ({"names": ["본캐", "부캐"]}, {"names": ["본캐", "부캐"], "challengers": False},
                    {"auto_top": 2}, {"auto_top": 2, "challengers": False}):
            with self.subTest(cfg=cfg):
                self.assertEqual(self.names(characters.pick_targets(self.roster(), cfg)), ["본캐", "부캐"])

    def test_names_mode_appends_highest_level_challengers_character_at_end(self):
        targets = characters.pick_targets(self.roster(), {"names": ["부캐", "본캐"], "challengers": True})
        self.assertEqual(self.names(targets), ["부캐", "본캐", "챌캐B"])

    def test_auto_top_mode_appends_challengers_character_and_keeps_first(self):
        targets = characters.pick_targets(self.roster(), {"auto_top": 2, "challengers": True})
        self.assertEqual(self.names(targets), ["본캐", "부캐", "챌캐B"])

    def test_highest_level_does_not_depend_on_roster_order(self):
        roster = list(reversed(self.roster()))
        targets = characters.pick_targets(roster, {"names": ["본캐"], "challengers": True})
        self.assertEqual(self.names(targets), ["본캐", "챌캐B"])

    def test_no_duplicate_when_challengers_character_is_already_selected(self):
        for cfg in ({"names": ["본캐", "챌캐A"], "challengers": True}, {"auto_top": 3, "challengers": True}):
            with self.subTest(cfg=cfg):
                targets = characters.pick_targets(self.roster(), cfg)
                self.assertEqual(len(targets), len({t["ocid"] for t in targets}))
                self.assertEqual(sum(t["world_name"].startswith("챌린저스") for t in targets), 1)
        self.assertEqual(self.names(characters.pick_targets(
            self.roster(), {"names": ["본캐", "챌캐A"], "challengers": True})), ["본캐", "챌캐A"])

    def test_only_logs_when_account_has_no_challengers_character(self):
        roster = [c for c in self.roster() if not c["world_name"].startswith("챌린저스")]
        with mock.patch("sys.stdout", new_callable=io.StringIO) as output:
            targets = characters.pick_targets(roster, {"auto_top": 2, "challengers": True})
        self.assertEqual(self.names(targets), ["본캐", "부캐"])
        self.assertIn("챌린저스", output.getvalue())

    def test_world_name_missing_or_not_prefix_is_not_challengers(self):
        roster = self.roster()
        roster[2]["world_name"], roster[3]["world_name"] = None, "루나챌린저스"
        del roster[4]["world_name"]
        with mock.patch("sys.stdout", new_callable=io.StringIO):
            targets = characters.pick_targets(roster, {"auto_top": 1, "challengers": True})
        self.assertEqual(self.names(targets), ["본캐"])

    def test_empty_selection_is_not_filled_with_challengers_character(self):
        with mock.patch("sys.stdout", new_callable=io.StringIO):
            targets = characters.pick_targets(self.roster(), {"names": ["없는 캐릭터"], "challengers": True})
        self.assertEqual(targets, [])

    def test_non_true_values_do_not_enable(self):
        for value in ("false", 0, None):
            with self.subTest(value=value):
                self.assertEqual(self.names(characters.pick_targets(
                    self.roster(), {"auto_top": 1, "challengers": value})), ["본캐"])


class CollectionTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.now = datetime(2026, 11, 29, 12, tzinfo=util.KST)
        for patch in (mock.patch.object(characters, "CHAR_DIR", self.root / "characters"),
                      mock.patch.object(characters, "OBSERVED_EXP", self.root / "observed.json"),
                      mock.patch.object(characters, "now_kst", return_value=self.now),
                      # 호출 수를 정확히 세는 테스트라 빠진 날 채우기는 끈다 (FillHistoryTest에서 따로 검증)
                      mock.patch.object(characters, "HISTORY_FILL_DAYS", 0)):
            patch.start()
            self.addCleanup(patch.stop)
        self.client = mock.Mock()
        self.client.get.side_effect = self.response
        self.failed = set()
        self.quota = None
        self.targets = [{"ocid": f"secret-{i}", "character_name": f"캐릭터{i}",
                         "world_name": "세계", "character_class": "직업", "character_level": 280}
                        for i in range(2)]

    def response(self, path, **params):
        if path == self.quota:
            raise NexonQuotaError("limit")
        if path in self.failed:
            raise NexonError("failed")
        if path == "character/list":
            return {"account_list": [{"character_list": self.targets}]}
        if path == "character/basic":
            return {"character_name": "캐릭터", "character_level": 280}
        if path == "character/propensity":
            return {"charisma_level": 100}
        if path == "user/union":
            return {"union_level": 9000, "union_grade": "그랜드 마스터", "ocid": "secret"}
        return {}

    def seed(self, timestamp, **extra):
        self.previous = {"collected_at": self.now.isoformat(), "errors": [],
                         "daily_collected_at": timestamp, "propensity": {"charisma": 42},
                         "item": [{"item_name": "이전 장비"}],
                         "item_presets": [[{"item_name": "프리셋"}], [], []], "item_preset_no": 1,
                         **extra}
        for target in self.targets:
            util.write_json(characters.CHAR_DIR / util.safe_name(target["character_name"]) / "latest.json", self.previous)

    def calls(self, path):
        return [call for call in self.client.get.call_args_list if call.args[0] == path]

    def test_shape_logs_fetched_responses_once_and_omit_values(self):
        responses = {
            "user/achievement": {"ocid": "private-ocid", "등급": "비공개 등급", "score": 9876},
            "character/other-stat": {"character_name": "비공개 캐릭터", "groups": [
                {"label": "비공개 능력치", "value": 4321}]},
        }

        def response(path, **params):
            return responses[path] if path in responses else self.response(path, **params)

        self.client.get.side_effect = response
        with mock.patch.object(characters, "SHAPE_LOG_KEYS", ("achievement", "other_stat")), \
                mock.patch("sys.stdout", new_callable=io.StringIO) as output:
            characters.collect(self.client, {})
        lines = [line for line in output.getvalue().splitlines() if line.startswith("[shape]")]
        self.assertEqual(lines, [
            f"[shape] {key} {json.dumps(characters.shape(responses[path]), ensure_ascii=False)}"
            for key, path in (("achievement", "user/achievement"),
                              ("other_stat", "character/other-stat"))
        ])
        for secret in ("private-ocid", "비공개 등급", "9876", "비공개 캐릭터", "비공개 능력치", "4321"):
            self.assertNotIn(secret, "\n".join(lines))
        self.assertEqual(len(self.calls("character/other-stat")), 2)
        self.client.reset_mock()
        with mock.patch.object(characters, "SHAPE_LOG_KEYS", ("achievement", "other_stat")), \
                mock.patch("sys.stdout", new_callable=io.StringIO) as output:
            characters.collect(self.client, {})
        self.assertNotIn("[shape]", output.getvalue())
        self.assertEqual(self.calls("user/achievement"), [])
        self.assertEqual(self.calls("character/other-stat"), [])

    def test_failed_responses_do_not_log_shapes(self):
        self.failed = {"user/achievement", "character/other-stat"}
        with mock.patch.object(characters, "SHAPE_LOG_KEYS", ("achievement", "other_stat")), \
                mock.patch("sys.stdout", new_callable=io.StringIO) as output:
            characters.collect(self.client, {})
        self.assertNotIn("[shape]", output.getvalue())

    def test_other_stat_logs_only_first_target(self):
        self.seed(self.now.isoformat())
        first_folder = characters.CHAR_DIR / util.safe_name(self.targets[0]["character_name"])
        previous = util.read_json(first_folder / "latest.json")
        previous["daily_collected_at"] = "2026-11-28T12:00:00+09:00"
        util.write_json(first_folder / "latest.json", previous)
        with mock.patch.object(characters, "SHAPE_LOG_KEYS", ("achievement", "other_stat")), \
                mock.patch("sys.stdout", new_callable=io.StringIO) as output:
            characters.collect(self.client, {})
        self.assertEqual(output.getvalue().count("[shape] other_stat "), 1)
        # 첫 캐릭터는 재사용하고 두 번째 캐릭터만 재조회해도 로그를 늘리지 않습니다.
        second_folder = characters.CHAR_DIR / util.safe_name(self.targets[1]["character_name"])
        util.write_json(second_folder / "latest.json", previous)
        self.client.reset_mock()
        with mock.patch.object(characters, "SHAPE_LOG_KEYS", ("achievement", "other_stat")), \
                mock.patch("sys.stdout", new_callable=io.StringIO) as output:
            characters.collect(self.client, {})
        self.assertEqual(len(self.calls("character/other-stat")), 1)
        self.assertNotIn("[shape]", output.getvalue())

    def test_shape_logs_are_disabled_by_default(self):
        self.assertEqual(characters.SHAPE_LOG_KEYS, ())
        with mock.patch("sys.stdout", new_callable=io.StringIO) as output:
            characters.collect(self.client, {})
        self.assertNotIn("[shape]", output.getvalue())
        self.assertEqual(len(self.calls("user/achievement")), 1)
        self.assertEqual(len(self.calls("character/other-stat")), 2)

    def test_today_reuses_daily_slim_values(self):
        self.seed(self.now.isoformat())
        result = characters.collect(self.client, {})
        for path in characters.DAILY.values():
            self.assertEqual(self.calls(path), [])
        for c in result["characters"]:
            for key in ("propensity", "daily_collected_at"):
                self.assertEqual(c[key], self.previous[key])
        # 장비·어빌리티·하이퍼스탯은 하루 1회 수집이 끝났어도 매 실행 새로 받는다
        for path in characters.EVERY_RUN.values():
            self.assertEqual(len(self.calls(path)), 2)
        for c in result["characters"]:
            self.assertEqual(c["item"], [])
            self.assertEqual(c["item_presets"], [[], [], []])

    def test_every_run_presets_failure_reuses_previous_values(self):
        self.seed(self.now.isoformat(), ability={"preset_no": 2, "presets": []},
                  hyper_stat={"preset_no": 3, "presets": []})
        self.targets = self.targets[:1]
        self.failed = {"character/item-equipment", "character/hyper-stat"}
        result = characters.collect(self.client, {})
        c = result["characters"][0]
        self.assertEqual(c["item"], self.previous["item"])
        self.assertEqual(c["item_presets"], self.previous["item_presets"])
        self.assertEqual(c["item_preset_no"], 1)
        self.assertEqual(c["hyper_stat"], {"preset_no": 3, "presets": []})
        self.assertEqual(c["ability"]["preset_no"], None)  # 받은 값(번호 없는 응답)이 우선
        self.assertEqual(c["errors"], ["item: failed", "hyper_stat: failed"])

    def test_old_missing_or_invalid_daily_is_refreshed(self):
        for timestamp, errors in (((self.now - timedelta(days=1)).isoformat(), []),
                                  (None, []), ("invalid", [])):
            with self.subTest(timestamp=timestamp, errors=errors):
                self.client.reset_mock()
                self.seed(timestamp, errors=errors)
                result = characters.collect(self.client, {})
                for path in characters.DAILY.values():
                    self.assertEqual(len(self.calls(path)), 2)
                self.assertEqual(result["characters"][0]["daily_collected_at"], self.now.isoformat())
                self.assertEqual(result["characters"][0]["propensity"]["charisma"], 100)

    def test_today_retries_only_failed_daily_key(self):
        self.targets = self.targets[:1]
        timestamp = (self.now - timedelta(hours=1)).isoformat()
        previous_matrix = {"cores": [{"name": "이전 코어", "level": 20}]}
        util.write_json(characters.CHAR_DIR / "account.json", {"collected_at": timestamp})
        for fails in (True, False):
            with self.subTest(fails=fails):
                self.seed(timestamp, errors=["vmatrix: previous failure"], vmatrix=previous_matrix)
                self.failed = {"character/vmatrix"} if fails else set()
                self.client.reset_mock()
                result = characters.collect(self.client, {})
                self.assertEqual([call.args[0] for call in self.client.get.call_args_list],
                                 ["character/list", "character/basic", "character/stat", "character/item-equipment",
                                  "character/ability", "character/hyper-stat", "character/vmatrix"])
                c = result["characters"][0]
                self.assertEqual(c["daily_collected_at"], timestamp)
                self.assertEqual(c["propensity"], self.previous["propensity"])
                self.assertEqual(c["errors"], ["vmatrix: failed"] if fails else [])
                self.assertEqual(c["vmatrix"], previous_matrix if fails else {
                    "cores": [], "remain_slot_upgrade_point": None})
                saved = util.read_json(characters.CHAR_DIR / util.safe_name(self.targets[0]["character_name"]) / "latest.json")
                for key in ("vmatrix", "errors", "daily_collected_at"):
                    self.assertEqual(saved[key], c[key])

    def test_full_refreshes_characters_and_account(self):
        self.seed(self.now.isoformat())
        util.write_json(characters.CHAR_DIR / "account.json", {"collected_at": self.now.isoformat()})
        characters.collect(self.client, {}, full=True)
        for path in characters.DAILY.values():
            self.assertEqual(len(self.calls(path)), 2)
        for path in characters.ACCOUNT.values():
            self.assertEqual(len(self.calls(path)), 1)

    def test_account_once_then_reused_and_union_compatible(self):
        first = characters.collect(self.client, {})
        for path in characters.ACCOUNT.values():
            self.assertEqual(len(self.calls(path)), 1)
            self.assertEqual(self.calls(path)[0].kwargs, {"ocid": "secret-0"})
        text = (characters.CHAR_DIR / "account.json").read_text(encoding="utf-8")
        self.assertNotIn("ocid", text)
        self.assertNotIn("secret", text)
        for c in first["characters"]:
            self.assertEqual(c["union"]["union_level"], 9000)
            self.assertEqual(characters.snapshot(c, "2026-11-29")["union_level"], 9000)
        self.client.reset_mock()
        second = characters.collect(self.client, {})
        self.assertEqual(first["account"], second["account"])
        for path in characters.ACCOUNT.values():
            self.assertEqual(self.calls(path), [])

    def test_account_saves_world_of_first_target(self):
        self.targets[0]["world_name"] = "스카니아"
        self.targets[1]["world_name"] = "루나"
        result = characters.collect(self.client, {})
        self.assertEqual(result["account"]["world_name"], "스카니아")
        self.assertEqual(util.read_json(characters.CHAR_DIR / "account.json")["world_name"], "스카니아")

    def test_account_world_kept_when_union_raider_fails(self):
        util.write_json(characters.CHAR_DIR / "account.json", {
            "union_raider": {"stats": ["STR 80 증가"], "occupied": []}, "world_name": "스카니아",
            "collected_at": "2026-11-28T12:00:00+09:00"})
        self.targets[0]["world_name"] = "루나"
        self.failed = {"user/union-raider"}
        result = characters.collect(self.client, {})
        self.assertEqual(result["account"]["union_raider"]["stats"], ["STR 80 증가"])
        self.assertEqual(result["account"]["world_name"], "스카니아")
        self.assertEqual(len(result["account"]["errors"]), 1)

    def test_account_world_none_in_target_is_none(self):
        self.targets[0]["world_name"] = None
        result = characters.collect(self.client, {})
        self.assertIsNone(result["account"]["world_name"])

    def test_union_is_not_attached_to_character_of_other_world(self):
        self.targets[0]["world_name"] = "스카니아"
        self.targets[1]["world_name"] = "챌린저스1"
        result = characters.collect(self.client, {})
        first, second = result["characters"]
        self.assertEqual(first["union"]["union_level"], 9000)
        self.assertNotIn("union", second)
        saved = util.read_json(characters.CHAR_DIR / util.safe_name("캐릭터1") / "latest.json")
        self.assertNotIn("union", saved)
        self.assertIsNone(characters.snapshot(second, "2026-11-29")["union_level"])

    def test_previous_union_is_reused_only_in_same_world(self):
        self.seed(self.now.isoformat(), union={"union_level": 1234})
        util.write_json(characters.CHAR_DIR / "account.json", {"collected_at": self.now.isoformat(), "world_name": "스카니아"})
        self.targets[0]["world_name"] = "스카니아"
        self.targets[1]["world_name"] = "챌린저스1"
        first, second = characters.collect(self.client, {})["characters"]
        self.assertEqual(first["union"], {"union_level": 1234})
        self.assertNotIn("union", second)

    def test_union_is_attached_when_account_world_is_unknown(self):
        for account_world in ("missing", None):
            with self.subTest(account_world=account_world):
                self.seed(self.now.isoformat(), union={"union_level": 1234})
                account = {"collected_at": self.now.isoformat()}
                if account_world == "missing":
                    account["union"] = {"level": 7000}
                else:
                    account.update(union={"level": 7000}, world_name=None)
                util.write_json(characters.CHAR_DIR / "account.json", account)
                self.targets[0]["world_name"] = "스카니아"
                self.targets[1]["world_name"] = "챌린저스1"
                for c in characters.collect(self.client, {})["characters"]:
                    self.assertEqual(c["union"], {"union_level": 7000})

    def test_collect_adds_challengers_character_without_changing_account_character(self):
        self.targets[0]["world_name"] = "스카니아"
        self.targets[1]["world_name"] = "스카니아"
        self.targets.append({"ocid": "secret-2", "character_name": "챌린저스캐", "world_name": "챌린저스1",
                             "character_class": "직업", "character_level": 261})
        result = characters.collect(self.client, {"names": ["캐릭터0", "캐릭터1"], "challengers": True})
        self.assertEqual([call.kwargs for call in self.calls("user/union")], [{"ocid": "secret-0"}])
        self.assertEqual(len(self.calls("character/stat")), 3)
        self.assertEqual(len(result["characters"]), 3)
        self.assertEqual(result["account"]["world_name"], "스카니아")
        self.assertNotIn("union", result["characters"][2])
        self.assertEqual(result["characters"][0]["union"]["union_level"], 9000)

    def test_account_old_or_missing_timestamp_refreshes(self):
        for timestamp in (None, (self.now - timedelta(days=1)).isoformat()):
            self.client.reset_mock()
            util.write_json(characters.CHAR_DIR / "account.json", {"collected_at": timestamp})
            characters.collect(self.client, {})
            for path in characters.ACCOUNT.values():
                self.assertEqual(len(self.calls(path)), 1)

    def test_daily_failure_preserves_previous_slim_and_retries(self):
        self.seed((self.now - timedelta(days=1)).isoformat())
        self.failed = {"character/propensity", "character/item-equipment"}
        result = characters.collect(self.client, {})
        for c in result["characters"]:
            self.assertEqual(c["propensity"], {"charisma": 42})
            self.assertEqual(c["item"], self.previous["item"])
            self.assertEqual(c["item_presets"], self.previous["item_presets"])
            self.assertEqual(len(c["errors"]), 2)
        self.failed.clear()
        self.client.reset_mock()
        characters.collect(self.client, {})
        self.assertEqual(len(self.calls("character/propensity")), 2)

    def test_account_error_is_recorded_and_previous_value_kept(self):
        util.write_json(characters.CHAR_DIR / "account.json", {
            "union": {"level": 8000}, "collected_at": "2026-11-28T12:00:00+09:00"})
        self.failed = {"user/union"}
        result = characters.collect(self.client, {})
        self.assertEqual(result["account"]["union"], {"level": 8000})
        self.assertEqual(len(result["account"]["errors"]), 1)

    def test_quota_preserves_all_files(self):
        self.seed(self.now.isoformat())
        util.write_json(characters.CHAR_DIR / "account.json", {"union": {"level": 8000}})
        before = {p: p.read_bytes() for p in self.root.rglob("*.json")}
        for path in ("user/union-raider", "character/stat"):
            with self.subTest(path=path):
                self.quota = path
                with self.assertRaises(NexonQuotaError):
                    characters.collect(self.client, {}, full=True)
                self.assertEqual({p: p.read_bytes() for p in self.root.rglob("*.json")}, before)

    def test_empty_targets_do_not_fetch_account(self):
        self.targets = []
        result = characters.collect(self.client, {})
        self.assertEqual(result["characters"], [])
        for path in characters.ACCOUNT.values():
            self.assertEqual(self.calls(path), [])

    def test_connection_and_parse_errors_are_recorded_and_previous_values_reused(self):
        from http.client import RemoteDisconnected
        self.seed(self.now.isoformat())
        self.targets = self.targets[:1]
        for error in (OSError("reset secret-0"), ConnectionResetError("reset secret-0"), ValueError("not json secret-0"),
                      RemoteDisconnected("closed secret-0"), NexonError("HTTP 500 secret-0")):
            with self.subTest(error=type(error).__name__):
                real = self.response

                def get(path, error=error, real=real, **params):
                    if path == "character/item-equipment":
                        raise error
                    return real(path, **params)

                self.client.get.side_effect = get
                with mock.patch("sys.stdout", new_callable=io.StringIO):
                    result = characters.collect(self.client, {})
                c = result["characters"][0]
                self.assertEqual(c["item"], self.previous["item"])  # 이전 값을 재사용
                self.assertEqual(len(c["errors"]), 1)
                self.assertTrue(c["errors"][0].startswith("item: "))
                self.assertNotIn("secret-0", c["errors"][0])
                self.assertIn("***", c["errors"][0])
                self.assertNotIn("presets", self.history_of()[-1])  # 못 받았으므로 presets에서도 빠짐
                for path in self.root.rglob("*.json"):
                    self.assertNotIn("secret-", path.read_text(encoding="utf-8"))

    def test_quota_is_still_raised_and_other_characters_survive_a_parse_error(self):
        real = self.response

        def get(path, **params):
            if path == "character/stat" and params.get("ocid") == "secret-0":
                raise ValueError("not json")
            return real(path, **params)

        self.client.get.side_effect = get
        result = characters.collect(self.client, {})
        self.assertEqual(len(result["characters"]), 2)  # stat 해석 오류는 그 항목의 오류일 뿐 수집은 계속
        self.assertEqual(result["characters"][0]["errors"], ["stat: not json"])
        self.quota = "character/hyper-stat"
        self.client.get.side_effect = real
        with self.assertRaises(NexonQuotaError):
            characters.collect(self.client, {})

    def preset_responses(self, **overrides):
        """프리셋 3종에 번호가 있는 응답 (item 3, ability 2, hyper_stat "1")"""
        responses = {"character/item-equipment": {"preset_no": 3}, "character/ability": {"preset_no": 2},
                     "character/hyper-stat": {"use_preset_no": "1"}, **overrides}

        def response(path, **params):
            if path in responses and path not in self.failed:
                return responses[path]
            return self.response(path, **params)

        self.client.get.side_effect = response

    def history_of(self, index=0):
        return util.read_json(characters.CHAR_DIR / util.safe_name(self.targets[index]["character_name"]) / "history.json")

    def test_history_presets_hold_numbers_received_this_run(self):
        self.preset_responses()
        result = characters.collect(self.client, {})
        for index, c in enumerate(result["characters"]):
            today = self.history_of(index)[-1]
            self.assertEqual(today["presets"], {"item": 3, "ability": 2, "hyper_stat": 1})
            self.assertEqual(c["history"][-1], today)

    def test_history_presets_omit_failed_missing_and_reused_items(self):
        self.seed((self.now - timedelta(hours=1)).isoformat(), ability={"preset_no": 1, "presets": []})
        self.preset_responses(**{"character/hyper-stat": {"use_preset_no": None}})  # 번호 없는 응답
        self.failed = {"character/ability"}  # 실패해서 이전 값(ability.preset_no 1)을 재사용
        result = characters.collect(self.client, {})
        self.assertEqual(result["characters"][0]["ability"]["preset_no"], 1)
        for index in range(2):
            self.assertEqual(self.history_of(index)[-1]["presets"], {"item": 3})

    def test_history_presets_key_is_absent_when_nothing_was_received(self):
        self.failed = set(characters.EVERY_RUN[key] for key in characters.PRESET_KEYS)
        characters.collect(self.client, {})
        self.assertNotIn("presets", self.history_of()[-1])
        self.failed = set()
        self.preset_responses(**{"character/item-equipment": {}, "character/ability": {"preset_no": True},
                                 "character/hyper-stat": {"use_preset_no": "x"}})
        characters.collect(self.client, {})
        self.assertNotIn("presets", self.history_of()[-1])

    def test_history_presets_are_rewritten_every_run_not_inherited(self):
        self.preset_responses()
        characters.collect(self.client, {})
        util.write_json(characters.CHAR_DIR / util.safe_name(self.targets[0]["character_name"]) / "history.json",
                        [{**self.history_of()[-1], "boss_combat_power": 99}])
        self.preset_responses(**{"character/item-equipment": {"preset_no": 1}, "character/hyper-stat": {"use_preset_no": 2}})
        self.failed = {"character/ability"}
        characters.collect(self.client, {})
        today = self.history_of()[-1]
        self.assertEqual(today["boss_combat_power"], 99)  # 보스 전투력은 기존대로 이어받음
        self.assertEqual(today["presets"], {"item": 1, "hyper_stat": 2})  # 앞선 실행의 ability는 이어받지 않음

    def test_snapshot_presets_are_numbers_only_in_fixed_order(self):
        c = {"basic": {"character_level": 280}, "stat": {"전투력": "1,000"}}
        raw = {"hyper_stat": {"use_preset_no": "2"}, "ability": {"preset_no": 1}, "item": {"preset_no": 3, "name": "비공개"}}
        self.assertEqual(list(characters.snapshot(c, "2026-11-29", raw)["presets"].items()),
                         [("item", 3), ("ability", 1), ("hyper_stat", 2)])
        self.assertNotIn("presets", characters.snapshot(c, "2026-11-29"))  # 날짜 지정 채우기 등 raw가 없을 때
        self.assertNotIn("presets", characters.snapshot(c, "2026-11-29", {"stat": {}, "ability": None}))
        self.assertEqual(characters.snapshot(c, "2026-11-29", {"ability": {"preset_no": "2"}})["presets"], {"ability": 2})
        self.assertNotIn("presets", json.dumps(characters.history_day_snapshot(
            {"character_level": 1, "character_exp": 1}, {"final_stat": [{"stat_name": "전투력", "stat_value": "5"}]}, "2026-11-28")))

    def test_site_boss_defaults_use_first_config_number_of_each_item(self):
        cfg = {"A": {"hyper_stat": [2, 3], "ability": [2], "item": [1, 3], "union": [1]},
               "B": {"hyper_stat": [2]}, "C": {"hyper_stat": 2}, "D": {"union": [1]}}
        with mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            defaults = characters.boss_default_presets(cfg)
        self.assertEqual(defaults, {"A": {"item": 1, "ability": 2, "hyper_stat": 2}, "B": {"hyper_stat": 2}})
        self.assertIn("C 보스 프리셋 설정 오류", out.getvalue())
        self.assertEqual(characters.boss_default_presets(None), {})
        self.assertEqual(characters.boss_default_presets([1]), {})

    def test_probe_quota_still_saves_collected_characters_and_account(self):
        self.targets.extend([
            {**self.targets[0], "ocid": f"probe-{i}", "character_name": f"부캐{i}", "character_level": 270}
            for i in range(2)
        ])

        def response(path, **params):
            if params.get("ocid") == "probe-0":
                raise NexonQuotaError("limit")
            return self.response(path, **params)

        self.client.get.side_effect = response
        result = characters.collect(self.client, {"auto_top": 2})
        self.assertEqual(len(result["characters"]), 2)
        self.assertEqual(util.read_json(characters.CHAR_DIR / "account.json"), result["account"])
        self.assertEqual(result["account"]["union"]["level"], 9000)
        for target, c in zip(self.targets[:2], result["characters"]):
            folder = characters.CHAR_DIR / util.safe_name(target["character_name"])
            self.assertEqual(util.read_json(folder / "latest.json"),
                             {key: value for key, value in c.items() if key != "history"})
            self.assertEqual(util.read_json(folder / "history.json"), c["history"])
            self.assertEqual(len(c["history"]), 1)
        self.assertEqual(self.client.get.call_args_list[-1],
                         mock.call("character/basic", ocid="probe-0"))


class FillHistoryTest(unittest.TestCase):
    """오늘(2026-11-29) 수집 뒤 history의 빠진 날을 날짜 지정 조회로 채우는 동작"""
    STAT = {"final_stat": [{"stat_name": "전투력", "stat_value": "123,456"}]}

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.now = datetime(2026, 11, 29, 12, tzinfo=util.KST)
        for patch in (mock.patch.object(characters, "CHAR_DIR", self.root / "characters"),
                      mock.patch.object(characters, "OBSERVED_EXP", self.root / "observed.json"),
                      mock.patch.object(characters, "now_kst", return_value=self.now)):
            patch.start()
            self.addCleanup(patch.stop)
        self.client = mock.Mock()
        self.client.get.side_effect = self.response
        self.client.remaining.return_value = 10**9
        self.targets = [{"ocid": f"secret-{i}", "character_name": f"캐릭터{i}", "world_name": "세계",
                         "character_class": "직업", "character_level": 280} for i in range(2)]
        self.dated_override = None  # (path, ocid, date) -> 응답 또는 예외를 돌려주는 함수
        self.created = None  # 오늘 basic 응답에 넣을 character_date_create

    def response(self, path, **params):
        if path == "character/list":
            return {"account_list": [{"character_list": self.targets}]}
        if "date" in params:
            if self.dated_override:
                result = self.dated_override(path, params["ocid"], params["date"])
                if result is not None:
                    if isinstance(result, Exception):
                        raise result
                    return result
            if path == "character/basic":
                return {"character_level": 270, "character_exp": 5000, "character_exp_rate": "12.5"}
            return self.STAT
        if path == "character/basic":
            return {"character_level": 280, "character_exp": 9000, "character_exp_rate": "50.0",
                    **({"character_date_create": self.created} if self.created is not None else {})}
        return {}

    def folder(self, index=0):
        return characters.CHAR_DIR / util.safe_name(self.targets[index]["character_name"])

    def seed_history(self, days, index=0, exp=1):
        util.write_json(self.folder(index) / "history.json", [
            {"date": d, "level": 1, "exp": exp, "exp_rate": 0.0, "combat_power": 1, "arcane_force": 0,
             "authentic_force": 0, "union_level": None, "dojang_floor": None} for d in days])

    def dated(self, path="character/basic", ocid=None):
        return [c for c in self.client.get.call_args_list
                if c.args[0] == path and "date" in c.kwargs and (ocid is None or c.kwargs["ocid"] == ocid)]

    def saved_dates(self, index=0):
        return [h["date"] for h in util.read_json(self.folder(index) / "history.json")]

    @staticmethod
    def days(first, count):
        start = datetime.fromisoformat(first)
        return [(start - timedelta(days=i)).strftime("%Y-%m-%d") for i in range(count)]

    def collect(self, **kwargs):
        with mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            result = characters.collect(self.client, {}, **kwargs)
        self.log = out.getvalue()
        return result

    def test_fills_only_missing_days_and_keeps_existing(self):
        self.seed_history(["2026-11-28", "2026-11-26"], exp=777)
        result = self.collect()
        # 11-28, 11-26은 이미 있어 조회하지 않고, 11-27부터 최신순으로 10일
        expected = ["2026-11-27", *self.days("2026-11-25", 9)]
        self.assertEqual([c.kwargs["date"] for c in self.dated("character/basic", "secret-0")], expected)
        self.assertEqual([c.kwargs["date"] for c in self.dated("character/stat", "secret-0")], expected)
        saved = util.read_json(self.folder() / "history.json")
        dates = [h["date"] for h in saved]
        self.assertEqual(dates, sorted(dates))
        self.assertEqual(sorted(dates), sorted({"2026-11-28", "2026-11-26", "2026-11-29", *expected}))
        for kept in ("2026-11-28", "2026-11-26"):
            self.assertEqual(next(h for h in saved if h["date"] == kept)["exp"], 777)
        filled = next(h for h in saved if h["date"] == "2026-11-27")
        self.assertEqual((filled["level"], filled["exp"], filled["exp_rate"], filled["combat_power"]),
                         (270, 5000, 12.5, 123456))
        self.assertIsNone(filled["union_level"])
        self.assertIsNone(filled["dojang_floor"])
        # 저장 파일과 반환값이 같고 오늘 값은 오늘 수집한 값
        self.assertEqual(result["characters"][0]["history"], saved)
        self.assertEqual(next(h for h in saved if h["date"] == "2026-11-29")["level"], 280)
        self.assertIn("[characters] 캐릭터0 빠진 기록 10일 채움", self.log)

    def test_days_before_creation_date_are_not_queried(self):
        for created in ("2026-11-25T00:00+09:00", "2026-11-24T16:00:00+00:00"):  # 두 번째는 UTC 표기의 KST 11-25
            with self.subTest(created=created):
                self.setUp()
                self.created = created
                self.collect()
                for path in ("character/basic", "character/stat"):
                    self.assertEqual([c.kwargs["date"] for c in self.dated(path, "secret-0")],
                                     ["2026-11-28", "2026-11-27", "2026-11-26", "2026-11-25"])  # 생성일 당일은 조회
                self.assertEqual(self.saved_dates(), ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"])
                # 다음 실행은 더 조회할 날이 없다
                self.client.reset_mock()
                self.client.get.side_effect = self.response
                self.collect()
                self.assertEqual(self.dated(), [])

    def test_character_created_on_collection_day_or_yesterday(self):
        self.created = "2026-11-29T00:00+09:00"
        self.collect()
        self.assertEqual(self.dated(), [])
        self.assertEqual(self.saved_dates(), ["2026-11-29"])
        self.setUp()
        self.created = "2026-11-28T00:00+09:00"
        self.collect()
        self.assertEqual([c.kwargs["date"] for c in self.dated("character/basic", "secret-0")], ["2026-11-28"])

    def test_unknown_creation_date_keeps_existing_behavior(self):
        for created in (None, "", "garbage", 20261125, "2026-13-45T00:00+09:00"):
            with self.subTest(created=created):
                self.setUp()
                self.created = created
                self.collect()
                self.assertEqual([c.kwargs["date"] for c in self.dated("character/basic", "secret-0")],
                                 self.days("2026-11-28", 10))

    def test_created_date_parsing(self):
        for value, expected in (("2026-08-31T00:00+09:00", date(2026, 8, 31)),
                                ("2026-08-30T15:00:00+00:00", date(2026, 8, 31)),
                                ("2026-08-31T00:00", date(2026, 8, 31)), ("2026-08-31", date(2026, 8, 31)),
                                (None, None), ("", None), ("garbage", None), (123, None)):
            with self.subTest(value=value):
                self.assertEqual(characters.created_date({"character_date_create": value}), expected)
        for basic in (None, [], {}, "x"):
            self.assertIsNone(characters.created_date(basic))

    def test_fill_history_entries_without_creation_date_still_work(self):
        history = [{"date": "2026-11-28"}]
        client = mock.Mock()
        client.remaining.return_value = 10**9
        client.get.side_effect = lambda path, **params: (
            {"character_level": 270, "character_exp": 5000, "character_exp_rate": "12.5"}
            if path == "character/basic" else self.STAT)
        with mock.patch("sys.stdout", new_callable=io.StringIO):
            characters.fill_history(client, [("o", "캐", history, self.root / "h.json")], date(2026, 11, 29), 0)
            characters.fill_history(client, [("o", "캐", history, self.root / "h.json", date(2026, 11, 28))],
                                    date(2026, 11, 29), 0)
        self.assertEqual(len(history), 11)

    def test_today_is_never_a_fill_target_and_complete_history_costs_nothing(self):
        self.seed_history(self.days("2026-11-28", 30))
        self.seed_history(self.days("2026-11-28", 30), index=1)
        self.collect()
        self.assertEqual(self.dated(), [])
        self.assertEqual(self.dated("character/stat"), [])
        self.client.remaining.assert_not_called()
        self.assertNotIn("빠진 기록", self.log)

    def test_latest_first_max_10_per_character_and_resumes_next_run(self):
        result = self.collect()
        for ocid in ("secret-0", "secret-1"):
            self.assertEqual([c.kwargs["date"] for c in self.dated("character/basic", ocid)],
                             self.days("2026-11-28", 10))
        self.assertEqual(len(self.dated()) + len(self.dated("character/stat")), 2 * 10 * 2)
        self.assertEqual(self.saved_dates(), sorted(self.days("2026-11-29", 11)))
        self.assertEqual(result["characters"][1]["history"], util.read_json(self.folder(1) / "history.json"))
        self.client.reset_mock()
        self.client.get.side_effect = self.response
        self.collect()
        self.assertEqual([c.kwargs["date"] for c in self.dated("character/basic", "secret-0")],
                         self.days("2026-11-18", 10))
        self.assertEqual(self.saved_dates(), sorted(self.days("2026-11-29", 21)))

    def test_window_is_30_days_from_yesterday(self):
        self.targets = self.targets[:1]
        self.seed_history(self.days("2026-11-28", 29))  # 11-28 ~ 10-31 보유
        self.collect()
        self.assertEqual([c.kwargs["date"] for c in self.dated()], ["2026-10-30"])  # 10-29는 31일 전이라 제외
        self.assertIn("2026-10-30", self.saved_dates())
        self.assertNotIn("2026-10-29", self.saved_dates())

    def test_error_stops_only_that_character_and_keeps_today(self):
        def override(path, ocid, date):
            if ocid == "secret-0" and date == "2026-11-26":
                return NexonError(f"HTTP 400 {path}: bad request for {ocid}")

        self.dated_override = override
        result = self.collect()
        self.assertEqual(self.saved_dates(0), ["2026-11-27", "2026-11-28", "2026-11-29"])
        self.assertEqual(len(self.saved_dates(1)), 11)
        self.assertEqual(len(result["characters"]), 2)
        self.assertEqual(result["characters"][0]["history"], util.read_json(self.folder(0) / "history.json"))
        self.assertTrue((self.folder(0) / "latest.json").exists())
        self.assertNotIn("secret-0", self.log)
        self.assertIn("[characters] 캐릭터0 빠진 기록 2일 채움", self.log)

    def test_incomplete_responses_are_not_saved_and_stop_that_character(self):
        basic_ok = {"character_level": 270, "character_exp": 5000, "character_exp_rate": "12.5"}
        cases = {
            "no level": ("character/basic", {**basic_ok, "character_level": None}),
            "no exp": ("character/basic", {k: v for k, v in basic_ok.items() if k != "character_exp"}),
            "empty basic": ("character/basic", {}),
            "no combat power": ("character/stat", {"final_stat": []}),
            "zero combat power": ("character/stat", {"final_stat": [{"stat_name": "전투력", "stat_value": "0"}]}),
            "empty stat": ("character/stat", {}),
            "stat fails after basic": ("character/stat", NexonError("HTTP 500")),
            "garbage rate": ("character/basic", {**basic_ok, "character_exp_rate": "abc"}),
        }
        for label, (bad_path, bad) in cases.items():
            with self.subTest(label):
                self.setUp()

                def override(path, ocid, date, bad_path=bad_path, bad=bad):
                    if ocid == "secret-0" and date == "2026-11-27" and path == bad_path:
                        return bad

                self.dated_override = override
                self.collect()
                self.assertEqual(self.saved_dates(0), ["2026-11-28", "2026-11-29"])
                self.assertEqual(len(self.saved_dates(1)), 11)  # 다른 캐릭터는 계속 채움
                self.assertEqual(len(self.dated("character/basic", "secret-0")), 2)  # 이후 날짜는 조회하지 않음

    def test_quota_stops_everything_but_saves_today_and_filled_days(self):
        def override(path, ocid, date):
            if date == "2026-11-27":
                return NexonQuotaError("limit")

        self.dated_override = override
        result = self.collect()
        self.assertEqual(self.dated("character/basic", "secret-1"), [])
        self.assertEqual(self.saved_dates(0), ["2026-11-28", "2026-11-29"])
        self.assertEqual(self.saved_dates(1), ["2026-11-29"])
        for index in (0, 1):
            self.assertEqual(result["characters"][index]["history"],
                             util.read_json(self.folder(index) / "history.json"))
            self.assertTrue((self.folder(index) / "latest.json").exists())
        self.assertTrue((characters.CHAR_DIR / "roster.json").exists())
        self.assertTrue((characters.CHAR_DIR / "account.json").exists())
        self.assertTrue(characters.OBSERVED_EXP.exists())

    def test_quota_during_today_collection_still_writes_nothing(self):
        before = list(self.root.rglob("*.json"))

        def response(path, **params):
            if path == "character/stat" and "date" not in params:
                raise NexonQuotaError("limit")
            return self.response(path, **params)

        self.client.get.side_effect = response
        with self.assertRaises(NexonQuotaError):
            characters.collect(self.client, {})
        self.assertEqual(list(self.root.rglob("*.json")), before)
        self.assertEqual(self.dated(), [])

    def test_already_exceeded_client_makes_no_http_call(self):
        from collector.nexon import Client
        client = Client(api_key="test", min_interval=0, usage_file=self.root / "usage.json")
        client.quota_exceeded = True
        history = [{"date": "2026-11-29"}]
        with mock.patch("urllib.request.urlopen") as urlopen, mock.patch("sys.stdout", new_callable=io.StringIO):
            characters.fill_history(client, [("secret-0", "캐릭터0", history, self.root / "history.json")], self.now.date(), 0)
        urlopen.assert_not_called()
        self.assertEqual(client.calls, 0)
        self.assertEqual(history, [{"date": "2026-11-29"}])

    def test_reserve_boundary(self):
        # 하루치 2회가 필요하므로 remaining - reserve가 2 이상일 때만 조회한다
        for extra, expected_days in ((1, 0), (2, 1), (3, 1), (4, 2)):
            with self.subTest(extra=extra):
                self.setUp()
                self.client.remaining.side_effect = lambda: 100 + extra - len(self.dated()) * 2
                result = self.collect(reserve=100)
                self.assertEqual(len(self.dated("character/basic")), expected_days)
                self.assertEqual(len(self.dated("character/stat")), expected_days)
                self.assertEqual(len(self.saved_dates(0)), 1 + expected_days)
                self.assertEqual(self.saved_dates(1), ["2026-11-29"])  # 예산 부족은 전체 중단
                self.assertEqual(len(result["characters"]), 2)

    def test_reserve_defaults_to_zero(self):
        self.client.remaining.return_value = 1
        self.collect()
        self.assertEqual(self.dated(), [])
        self.client.remaining.side_effect = lambda: 2 - len(self.dated()) * 2
        self.collect()
        self.assertEqual(len(self.dated("character/basic")), 1)

    def test_unexpected_exception_propagates_but_today_is_already_saved(self):
        self.dated_override = lambda path, ocid, date: RuntimeError("bug")
        with self.assertRaises(RuntimeError):
            self.collect()
        for index in (0, 1):
            self.assertEqual(self.saved_dates(index), ["2026-11-29"])
            self.assertTrue((self.folder(index) / "latest.json").exists())
        for path in (characters.CHAR_DIR / "roster.json", characters.CHAR_DIR / "account.json",
                     characters.OBSERVED_EXP):
            self.assertTrue(path.exists())

    def test_history_write_error_is_not_swallowed(self):
        real_write = characters.write_json
        writes = []

        def write(path, value):
            if path.name == "history.json" and path in writes:
                raise OSError("disk full")  # 채우기 뒤 두 번째 쓰기
            writes.append(path)
            return real_write(path, value)

        with mock.patch.object(characters, "write_json", side_effect=write):
            with self.assertRaises(OSError):
                self.collect()
        self.assertEqual(self.saved_dates(0), ["2026-11-29"])

    def test_connection_failures_on_real_client_keep_today_and_continue(self):
        from http.client import RemoteDisconnected
        from urllib.parse import parse_qs, urlparse
        from collector.nexon import Client

        class Body:
            def __init__(self, data):
                self.data = data

            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def read(self, *args):
                return self.data

        def failure(kind, ocid):
            if kind == "disconnected":
                raise RemoteDisconnected(f"closed {ocid}")
            if kind == "reset":
                raise ConnectionResetError(f"reset {ocid}")
            return Body(b"" if kind == "empty" else b"<html><body>Bad Gateway</body></html>")

        for kind in ("disconnected", "reset", "empty", "html"):
            with self.subTest(kind=kind):
                self.setUp()
                client = Client(api_key="test", min_interval=0, usage_file=self.root / "usage.json")

                def urlopen(req, timeout=None):
                    url = urlparse(req.full_url)
                    path, query = url.path.split("/v1/", 1)[1], parse_qs(url.query)
                    ocid, date = query.get("ocid", [None])[0], query.get("date", [None])[0]
                    if date == "2026-11-27" and ocid == "secret-0":
                        return failure(kind, ocid)
                    data = self.response(path, **{k: v[0] for k, v in query.items()})
                    return Body(json.dumps(data).encode())

                with mock.patch("urllib.request.urlopen", side_effect=urlopen),                         mock.patch("sys.stdout", new_callable=io.StringIO) as out:
                    result = characters.collect(client, {})
                log = out.getvalue()
                self.assertFalse(client.quota_exceeded)
                self.assertEqual(len(result["characters"]), 2)
                # 오늘 파일은 모두 저장됨
                for index in (0, 1):
                    self.assertTrue((self.folder(index) / "latest.json").exists())
                for path in (characters.CHAR_DIR / "roster.json", characters.CHAR_DIR / "account.json",
                             characters.OBSERVED_EXP):
                    self.assertTrue(path.exists())
                # 앞서 채운 날은 남고 실패한 날부터 그 캐릭터만 멈춤, 다음 캐릭터는 계속 채움
                self.assertEqual(self.saved_dates(0), ["2026-11-28", "2026-11-29"])
                self.assertEqual(len(self.saved_dates(1)), 11)
                for index in (0, 1):
                    self.assertEqual(result["characters"][index]["history"],
                                     util.read_json(self.folder(index) / "history.json"))
                self.assertIn("[characters] 캐릭터0 2026-11-27 기록 조회 실패", log)
                self.assertNotIn("secret-", log)

    def test_saved_files_and_log_do_not_contain_ocid(self):
        def override(path, ocid, date):
            if ocid == "secret-1" and date == "2026-11-27":
                return NexonError(f"HTTP 400 {path}: invalid ocid {ocid}")

        self.dated_override = override
        self.collect()
        texts = [p.read_text(encoding="utf-8") for p in self.root.rglob("*.json")]
        self.assertTrue(texts)
        for text in texts + [self.log]:
            self.assertNotIn("secret-", text)


class InnerGrowthSlimTest(unittest.TestCase):
    def test_new_character_summaries(self):
        raw = {
            "link_skill": {"ocid": "secret", "character_link_skill": [
                {"skill_name": "링크", "skill_level": 2, "skill_icon": "icon", "unused": 1}],
                "character_owned_link_skill": {"skill_name": "자신", "skill_level": 3}},
            "propensity": {"charisma_level": 100, "charm_level": 0, "date": "drop"},
            "vmatrix": {"character_v_core_equipment": [
                {"v_core_name": "코어", "v_core_level": 30, "v_core_type": "강화", "slot_id": "drop"},
                {"v_core_name": ""}, {}], "character_v_matrix_remain_slot_upgrade_point": 5},
            "other_stat": {"other_stat": [{"other_stat_type": "종류", "stat_info": [
                {"stat_name": "공격력", "stat_value": "10"}]}]},
        }
        result = characters.slim(raw)
        self.assertEqual(result["link_skill"], {"skills": [{"name": "링크", "level": 2, "icon": "icon"}],
                                                "own": {"name": "자신", "level": 3}})
        self.assertEqual(result["propensity"]["charisma"], 100)
        self.assertEqual(result["propensity"]["charm"], 0)
        self.assertIsNone(result["propensity"]["insight"])
        self.assertEqual(result["vmatrix"], {"cores": [{"name": "코어", "level": 30, "type": "강화"}],
                                            "remain_slot_upgrade_point": 5})
        self.assertEqual(result["other_stat"], [{"type": "종류", "stats": ["공격력: 10"]}])
        self.assertNotIn("secret", str(result))

    def test_account_summaries(self):
        raw = {
            "union": {"union_level": 9000, "union_grade": "등급", "union_artifact_level": 40, "ocid": "secret"},
            "union_raider": {"union_raider_stat": ["공격력 +5"], "union_occupied_stat": ["보공 +10%"]},
            "union_artifact": {"union_artifact_effect": [{"name": "효과", "level": 10, "unused": 1}],
                               "union_artifact_crystal": [{"name": "크리스탈", "level": 5}], "union_artifact_remain_ap": 3},
            "union_champion": {"union_champion": [{"champion_name": "용사", "champion_grade": "SS", "champion_class": "직업", "ocid": "secret"}],
                               "champion_badge_total_info": [{"stat": "데미지 +5%", "unused": 1}]},
            "achievement": {"account_list": [{"achievement_achieve": [{}]}]},
        }
        self.assertEqual(characters.slim_account(raw), {
            "union": {"level": 9000, "grade": "등급", "artifact_level": 40},
            "union_raider": {"stats": ["공격력 +5"], "occupied": ["보공 +10%"]},
            "union_artifact": {"effects": [{"name": "효과", "level": 10}], "crystals": [{"name": "크리스탈", "level": 5}], "remain_ap": 3},
            "union_champion": {"champions": [{"name": "용사", "grade": "SS", "class": "직업"}], "badge": ["데미지 +5%"]},
            "achievement": {"count": 1},
        })

    def test_achievement_count_sums_accounts_and_omits_private_fields(self):
        achievement = {"achievement_name": "비공개 업적", "achievement_description": "비공개 설명"}
        raw = {"achievement": {"account_list": [
            {"account_id": "private-account-1", "achievement_achieve": [achievement] * 359},
            {"account_id": "private-account-2", "achievement_achieve": [achievement] * 2},
            {"account_id": "private-account-3", "achievement_achieve": []},
        ]}}
        original = copy.deepcopy(raw)
        result = characters.slim_account(raw)
        self.assertEqual(result, {"achievement": {"count": 361}})
        encoded = json.dumps(result, ensure_ascii=False)
        for private in ("account_id", "private-account", "achievement_name",
                        "achievement_description", "비공개 업적", "비공개 설명"):
            self.assertNotIn(private, encoded)
        self.assertEqual(raw, original)

    def test_achievement_missing_or_null_lists_have_unknown_count(self):
        for value in (None, {}, {"account_list": None}, {"account_list": [{}]},
                      {"account_list": [{"achievement_achieve": None}]},
                      {"account_list": [{"achievement_achieve": [{}]}, {}]}):
            with self.subTest(value=value):
                self.assertEqual(characters.slim_account({"achievement": value}),
                                 {"achievement": {"count": None}})

    def test_achievement_empty_lists_have_zero_count(self):
        for accounts in ([], [{"achievement_achieve": []}],
                         [{"achievement_achieve": []}, {"achievement_achieve": []}]):
            with self.subTest(accounts=accounts):
                self.assertEqual(characters.slim_account({"achievement": {"account_list": accounts}}),
                                 {"achievement": {"count": 0}})

    def test_achievement_non_dict_has_unknown_count(self):
        for value in ("invalid", [{"account_list": []}], "", [], 1, True):
            with self.subTest(value=value):
                self.assertEqual(characters.slim_account({"achievement": value}),
                                 {"achievement": {"count": None}})

    def test_achievement_malformed_lists_have_unknown_count(self):
        for accounts in ([{"achievement_achieve": [{}]}, None],
                         {"achievement_achieve": []},
                         [{"achievement_achieve": "invalid"}]):
            with self.subTest(accounts=accounts):
                self.assertEqual(characters.slim_account({"achievement": {"account_list": accounts}}),
                                 {"achievement": {"count": None}})

    def test_null_and_absent_new_fields(self):
        for value in (None, {}):
            result = characters.slim({key: value for key in ("link_skill", "propensity", "vmatrix", "other_stat")})
            self.assertEqual(result["link_skill"], {"skills": [], "own": {}})
            self.assertEqual(result["vmatrix"], {"cores": [], "remain_slot_upgrade_point": None})
            self.assertEqual(result["other_stat"], [])
            account = characters.slim_account({key: value for key in characters.ACCOUNT})
            self.assertEqual(account["union_champion"], {"champions": [], "badge": []})
        self.assertEqual(characters.slim_account({}), {})


if __name__ == "__main__":
    unittest.main()

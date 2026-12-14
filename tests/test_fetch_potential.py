import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from collector import fetch_potential as fp
from collector import main as cmain

LINES = [[["INT +9%", 0.1]], [["INT +6%", 0.2]], [["INT +3%", 0.3]]]  # parse_tables 결과 모양(줄 3개)


def table_html(n=3):
    """공식 응답 조각 모양의 HTML: 표 n개, 각 표에 옵션 한 줄"""
    return "".join(f'<table><tr><th>옵션</th><th>확률</th></tr><tr><td>INT +{i}%</td><td>{i}.0000%</td></tr></table>'
                   for i in range(1, n + 1))


OK = table_html(3)
EMPTY_BODY = "  \n "
MAINTENANCE = "<!DOCTYPE html><HTML><head><title>점검</title></head><BODY><p>서비스 점검 중</p></BODY></HTML>"
NO_PERCENT = '<table><tr><td>INT +9</td><td>10.0000</td></tr></table>' * 3  # % 표기가 바뀐 마크업
NO_DATA = '<div class="no_data">검색 결과가 없습니다.</div>'  # 결과 없는 조각
ALL = [f"{c}|{g}" for c in fp.CUBES for g in fp.GRADES]  # 한 조합에 필요한 표 8개


def full_index(part, level):
    return {f"{k}|{part}|{level}": "h" for k in ALL}


def item(part, level, name="비밀 아이템"):
    return {"item_equipment_part": part, "item_equipment_slot": part, "item_level": level, "item_name": name}


class MissingCombosTest(unittest.TestCase):
    def test_all_present_returns_empty(self):
        potential = {"index": {**full_index(13, 150), **full_index(18, 90)}}
        self.assertEqual(fp.missing_combos(potential, {(13, 150), (18, 90)}), [])

    def test_partial_and_sorted_by_part_then_level(self):
        index = full_index(13, 150)
        del index["main|legendary|13|150"]
        potential = {"index": index}
        result = fp.missing_combos(potential, [(20, 30), (13, 150), (18, 90), (18, 100)])
        self.assertEqual([(m["part"], m["level"]) for m in result], [(13, 150), (18, 90), (18, 100), (20, 30)])
        self.assertEqual(result[0]["missing"], ["main|legendary"])
        self.assertEqual(result[1]["missing"], ALL)

    def test_unavailable_is_excluded(self):
        potential = {"index": {}, "unavailable": [f"{k}|18|90" for k in ALL]}
        self.assertEqual(fp.missing_combos(potential, {(18, 90), (13, 150)}),
                         [{"part": 13, "level": 150, "missing": ALL}])
        partial = {"index": {}, "unavailable": ["main|rare|18|90"]}
        self.assertNotIn("main|rare", fp.missing_combos(partial, {(18, 90)})[0]["missing"])
        self.assertEqual(len(fp.missing_combos(partial, {(18, 90)})[0]["missing"]), 7)

    def test_missing_unavailable_key_means_empty(self):
        self.assertEqual(len(fp.missing_combos({"index": {}}, {(13, 150)})[0]["missing"]), 8)
        self.assertEqual(len(fp.missing_combos({}, {(13, 150)})[0]["missing"]), 8)

    def test_level_is_capped_at_250(self):
        potential = {"index": full_index(13, 250)}
        self.assertEqual(fp.missing_combos(potential, {(13, 300), (13, 250)}), [])
        self.assertEqual(fp.missing_combos({"index": {}}, {(13, 300), (13, 250)})[0]["level"], 250)

    def test_combos_from_items_caps_level_and_skips_unknown_parts(self):
        chars = [{"item": [item("벨트", 300), item("벨트", 250), item("반지", 90), item("알수없음", 100),
                           item("반지", 0), item("펜던트", None)]}, {"item": None}, {}]
        self.assertEqual(fp.combos_from_items(chars), {(13, 250), (18, 90)})


class WarnMissingTest(unittest.TestCase):
    def collect(self, potential, combos, github=None):
        lines = []
        env = {"GITHUB_ACTIONS": github} if github is not None else {}
        with mock.patch.dict("os.environ", env, clear=True):
            result = fp.warn_missing(potential, combos, out=lines.append)
        return lines, result

    COMBOS = {(13, 150), (18, 90), (19, 120), (20, 30)}

    def test_message_has_part_names_count_and_guide(self):
        lines, result = self.collect({"index": {}}, self.COMBOS)
        self.assertEqual(lines, ["[potential] 확률표가 없는 장비 4조합(표 32개): 벨트 Lv.150, 반지 Lv.90, 펜던트 Lv.120, "
                                 "기계 심장 Lv.30 → python -m collector.fetch_potential 실행 후 커밋하세요"])
        self.assertEqual(len(result), 4)

    def test_github_annotation_only_when_env_is_true(self):
        for value, expected in (("true", 2), ("false", 1), ("", 1), (None, 1)):
            with self.subTest(value=value):
                lines, _ = self.collect({"index": {}}, self.COMBOS, github=value)
                self.assertEqual(len(lines), expected)
        lines, _ = self.collect({"index": {}}, self.COMBOS, github="true")
        self.assertTrue(lines[1].startswith("::warning title=잠재 확률표 누락::확률표가 없는 장비 4조합(표 32개): 벨트 Lv.150"))

    def test_github_escape(self):
        self.assertEqual(fp.github_escape("100%\r\n다음"), "100%25%0D%0A다음")

    def test_nothing_printed_when_nothing_missing(self):
        lines, result = self.collect({"index": full_index(13, 150)}, {(13, 150)}, github="true")
        self.assertEqual((lines, result), ([], []))
        lines, _ = self.collect({"index": {}, "unavailable": [f"{k}|13|150" for k in ALL]}, {(13, 150)}, github="true")
        self.assertEqual(lines, [])
        lines, _ = self.collect({"index": {}}, set())
        self.assertEqual(lines, [])

    def test_unknown_part_code_and_no_item_names(self):
        lines, _ = self.collect({"index": {}}, {(99, 10)})
        self.assertIn("부위99 Lv.10", lines[0])
        chars = [{"item": [item("벨트", 150, name="비밀 아이템")]}]
        lines, _ = self.collect({"index": {}}, fp.combos_from_items(chars), github="true")
        self.assertFalse(any("비밀" in line for line in lines))


class ClassifyPageTest(unittest.TestCase):
    def test_classification(self):
        cases = {"정상 조각": (OK, "ok"), "빈 본문": ("", "bad"), "공백뿐": (EMPTY_BODY, "bad"),
                 "점검 전체 문서": (MAINTENANCE, "bad"), "body만": ("<body>x</body>", "bad"),
                 "문서 안의 정상 표": ("<html>" + OK + "</html>", "bad"),
                 "% 없는 표": (NO_PERCENT, "bad"), "대문자 TABLE": ("<TABLE><tr><td>x</td></tr></TABLE>", "bad"),
                 "결과 없는 조각": (NO_DATA, "none"), "표 없는 짧은 문구": ("검색 결과가 없습니다", "none")}
        for label, (raw, kind) in cases.items():
            with self.subTest(label):
                self.assertEqual(fp.classify_page(raw)[1], kind)
        self.assertEqual(len(fp.classify_page(OK)[0]), 3)
        self.assertEqual(len(fp.classify_page(table_html(2))[0]), 2)  # 줄 수 검사는 호출부(main)가 함


class MainTest(unittest.TestCase):
    """fetch_raw·wanted_combos·출력 경로를 바꿔 실제 네트워크와 web/rules/potential.json 을 쓰지 않습니다."""

    def run_main(self, initial, responses, combos=((13, 150),)):
        """responses: {"cube|grade|부위|레벨": 응답 원문(HTML) 또는 예외, "*": 기본}. (저장 결과, 요청 키 목록, 로그)"""
        asked = []

        def fake_fetch_raw(cube, grade, part, level):
            key = f"{next(k for k, v in fp.CUBES.items() if v == cube)}|" \
                  f"{next(k for k, v in fp.GRADES.items() if v == grade)}|{part}|{level}"
            asked.append(key)
            result = responses[key] if key in responses else responses.get("*", OK)
            if isinstance(result, Exception):
                raise result
            return result

        buf = io.StringIO()
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "potential.json"
            if initial is not None:
                out.write_text(json.dumps(initial, ensure_ascii=False), encoding="utf-8")
            with mock.patch.object(fp, "OUT", out), mock.patch.object(fp, "fetch_raw", fake_fetch_raw), \
                    mock.patch.object(fp, "wanted_combos", lambda: set(combos)), \
                    mock.patch.object(fp.time, "sleep"), redirect_stdout(buf):
                self.assertEqual(fp.main(), 0)
            saved = json.loads(out.read_text(encoding="utf-8"))
        return saved, asked, buf.getvalue()

    def test_partial_no_table_is_recorded_as_unavailable(self):
        saved, asked, _ = self.run_main(None, {"main|rare|13|150": NO_DATA, "additional|legendary|13|150": "<p>없음</p>"})
        self.assertEqual(len(asked), 8)
        self.assertEqual(saved["unavailable"], ["additional|legendary|13|150", "main|rare|13|150"])
        self.assertEqual(len(saved["index"]), 6)
        self.assertEqual(fp.missing_combos(saved, {(13, 150)}), [])

    def test_single_todo_with_no_table_is_recorded(self):
        index = {k: "h" for k in full_index(13, 150) if k != "main|rare|13|150"}
        saved, asked, log = self.run_main({"tables": {}, "index": index}, {"*": NO_DATA})
        self.assertEqual(asked, ["main|rare|13|150"])
        self.assertEqual(saved["unavailable"], ["main|rare|13|150"])
        self.assertNotIn("점검 가능성", log)

    def test_bad_responses_and_errors_are_not_recorded(self):
        responses = {"main|rare|13|150": OSError("연결 실패"),
                     "main|epic|13|150": EMPTY_BODY,
                     "main|unique|13|150": MAINTENANCE,
                     "main|legendary|13|150": NO_PERCENT,
                     "additional|rare|13|150": table_html(1),
                     "additional|epic|13|150": table_html(2),
                     "additional|unique|13|150": table_html(4)}
        saved, asked, _ = self.run_main(None, responses)
        self.assertEqual(len(asked), 8)
        self.assertEqual(saved["unavailable"], [])
        self.assertEqual(list(saved["index"]), ["additional|legendary|13|150"])
        self.assertEqual(len(fp.missing_combos(saved, {(13, 150)})[0]["missing"]), 7)

    def test_all_empty_batch_is_not_recorded(self):
        for raw in (NO_DATA, "no data"):
            with self.subTest(raw=raw):
                saved, asked, log = self.run_main(None, {"*": raw}, combos=((13, 150), (18, 90)))
                self.assertEqual(len(asked), 16)
                self.assertEqual(saved["unavailable"], [])
                self.assertEqual(saved["index"], {})
                self.assertIn("정상 표를 하나도 받지 못해", log)
                self.assertIn("점검 가능성", log)

    def test_single_combo_all_empty_is_recorded(self):
        # 새 장비 조합 하나가 공식 페이지에 정말 표가 없으면 8개 요청이 전부 비어도 기록한다(매 실행 재요청·경고 방지)
        saved, asked, log = self.run_main(None, {"*": NO_DATA})
        self.assertEqual(len(asked), 8)
        self.assertEqual(len(saved["unavailable"]), 8)
        self.assertNotIn("점검 가능성", log)
        self.assertEqual(fp.missing_combos(saved, {(13, 150)}), [])

    def test_single_combo_with_errors_mixed_records_candidates(self):
        # 조합이 하나뿐이면 일괄 장애로 보지 않으므로 실패한 것만 빼고 후보는 기록한다
        saved, _, _ = self.run_main(None, {"*": NO_DATA, "main|rare|13|150": OSError("x")})
        self.assertEqual(len(saved["unavailable"]), 7)

    def test_multi_combo_without_any_table_is_not_recorded_even_with_errors(self):
        # 여러 조합에서 정상 표가 0건이면 실패·평문 오류가 섞여도 기록하지 않는다
        responses = {"*": "Too Many Requests", "main|rare|13|150": OSError("timeout"), "main|epic|18|90": EMPTY_BODY}
        saved, asked, log = self.run_main(None, responses, combos=((13, 150), (18, 90)))
        self.assertEqual(len(asked), 16)
        self.assertEqual(saved["unavailable"], [])
        self.assertIn("점검 가능성", log)

    def test_multi_combo_with_some_tables_records_candidates(self):
        # 같은 실행에서 정상 표를 받았으면 서비스는 정상이므로 표 없음 후보를 기록한다
        responses = {k: NO_DATA for k in full_index(18, 90)}
        saved, _, log = self.run_main(None, responses, combos=((13, 150), (18, 90)))
        self.assertEqual(sorted(saved["unavailable"]), sorted(full_index(18, 90)))
        self.assertEqual(len(saved["index"]), 8)
        self.assertNotIn("점검 가능성", log)

    def test_recorded_unavailable_and_existing_tables_are_not_requested_again(self):
        initial = {"tables": {"h": LINES}, "index": {"main|rare|13|150": "h"},
                   "unavailable": ["main|epic|13|150", "additional|rare|13|150"]}
        saved, asked, _ = self.run_main(initial, {})
        self.assertEqual(len(asked), 5)
        for key in ("main|rare|13|150", "main|epic|13|150", "additional|rare|13|150"):
            self.assertNotIn(key, asked)
        self.assertEqual(saved["unavailable"], ["additional|rare|13|150", "main|epic|13|150"])  # 기존 기록 유지
        self.assertEqual(len(saved["index"]), 6)

    def test_old_file_without_unavailable_key_still_works(self):
        saved, asked, _ = self.run_main({"tables": {}, "index": {}}, {})
        self.assertEqual(len(asked), 8)
        self.assertEqual(saved["unavailable"], [])
        self.assertEqual(len(saved["index"]), 8)

    def test_second_run_requests_nothing_after_all_tables_known(self):
        responses = {f"{k}|13|150": NO_DATA for k in ALL[:2]}
        saved, _, _ = self.run_main(None, responses)
        _, asked, _ = self.run_main(saved, {"*": NO_DATA})
        self.assertEqual(asked, [])

    def test_todo_order_is_same_as_before_for_new_file(self):
        _, asked, _ = self.run_main(None, {}, combos=((18, 90), (13, 150)))
        expected = [f"{c}|{g}|{p}|{lv}" for p, lv in ((13, 150), (18, 90)) for c in fp.CUBES for g in fp.GRADES]
        self.assertEqual(asked, expected)


class MainWarningTest(unittest.TestCase):
    """collector.main 의 경고 단계: 실패해도 사이트 빌드와 종료 코드에 영향이 없어야 합니다."""

    CHARS = [{"basic": {"character_name": "가"}, "item": [item("벨트", 150)]}]

    def run_site_only(self, potential_text=None, warn=None):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "potential.json"
            if potential_text is not None:
                out.write_text(potential_text, encoding="utf-8")
            data = Path(tmp) / "data"
            buf = io.StringIO()
            patches = [mock.patch.object(fp, "OUT", out), mock.patch.object(cmain, "DATA", data),
                       mock.patch.object(cmain, "load_config", lambda: {}),
                       mock.patch.object(cmain, "load_saved", lambda: ([], [], [dict(c) for c in self.CHARS], [], {})),
                       mock.patch.object(cmain.growth, "build_guide", lambda *a: {})]
            if warn is not None:
                patches.append(mock.patch.object(fp, "warn_missing", warn))
            build = mock.patch.object(cmain.site, "build")
            with build as site_build, redirect_stdout(buf):
                for p in patches:
                    p.start()
                try:
                    code = cmain.main(["--site-only"])
                finally:
                    for p in reversed(patches):
                        p.stop()
        return code, site_build, buf.getvalue()

    def test_warns_after_build_with_real_flow(self):
        with mock.patch.dict("os.environ", {"GITHUB_ACTIONS": "false"}):
            code, site_build, log = self.run_site_only(json.dumps({"index": {}}))
        self.assertEqual(code, 0)
        site_build.assert_called_once()
        self.assertIn("확률표가 없는 장비 1조합(표 8개): 벨트 Lv.150", log)
        self.assertNotIn("비밀", log)

    def test_no_output_when_nothing_missing(self):
        code, _, log = self.run_site_only(json.dumps({"index": full_index(13, 150)}))
        self.assertEqual(code, 0)
        self.assertNotIn("[potential]", log)

    def test_warning_failure_does_not_block_build(self):
        def boom(*a, **k):
            raise RuntimeError("터짐")
        code, site_build, log = self.run_site_only(json.dumps({"index": {}}), warn=boom)
        self.assertEqual(code, 0)
        site_build.assert_called_once()
        self.assertEqual([line for line in log.splitlines() if "[potential]" in line],
                         ["[potential] 확률표 누락 점검 중단: 터짐"])

    def test_unreadable_or_missing_potential_json_is_one_line_and_does_not_block(self):
        for text in (None, "{깨진 json", "[1, 2]"):
            with self.subTest(text=text):
                code, site_build, log = self.run_site_only(text)
                self.assertEqual(code, 0)
                site_build.assert_called_once()
                lines = [line for line in log.splitlines() if "[potential]" in line]
                self.assertEqual(len(lines), 1)
                self.assertIn("확률표 누락 점검 중단", lines[0])


if __name__ == "__main__":
    unittest.main()

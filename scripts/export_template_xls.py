#!/usr/bin/env python3
from __future__ import annotations

import argparse
import importlib
import json
from pathlib import Path


EXPECTED_HEADERS = [
    "相关学生",
    "登录账号",
    "相关班级",
    "获奖项目名称",
    "获奖时间",
    "地域级别",
    "获奖级别",
    "颁奖单位",
    "内容",
]


def load_rows(rows_path: Path) -> list[list[str]]:
    payload = json.loads(rows_path.read_text(encoding="utf-8"))
    if not isinstance(payload, list):
        raise ValueError("rows payload must be a list")

    output: list[list[str]] = []
    for item in payload:
        if not isinstance(item, list):
            raise ValueError("each row must be a list")
        normalized = ["" if value is None else str(value) for value in item]
        output.append(
            normalized[: len(EXPECTED_HEADERS)]
            + [""] * max(0, len(EXPECTED_HEADERS) - len(normalized))
        )
    return output


def read_template_sheet(template_path: Path):
    xlrd = importlib.import_module("xlrd")
    workbook = xlrd.open_workbook(str(template_path), formatting_info=True)
    if workbook.nsheets == 0:
        raise ValueError("template has no sheets")

    sheet = workbook.sheet_by_index(0)
    return workbook, sheet


def normalize_header_value(value: str) -> str:
    return value.strip()


def validate_headers(sheet) -> None:
    if sheet.nrows < 2:
        raise ValueError("template must contain at least two rows")

    actual = [
        normalize_header_value(
            str(sheet.cell_value(1, index)) if index < sheet.ncols else ""
        )
        for index in range(len(EXPECTED_HEADERS))
    ]
    expected = [normalize_header_value(item) for item in EXPECTED_HEADERS]
    if actual != expected:
        raise ValueError(
            f"template header mismatch: expected={','.join(expected)} actual={','.join(actual)}"
        )


def write_output(
    output_path: Path,
    template_book,
    template_sheet,
    rows: list[list[str]],
) -> None:
    xl_copy = importlib.import_module("xlutils.copy").copy
    workbook = xl_copy(template_book)
    worksheet = workbook.get_sheet(0)

    start_row = template_sheet.nrows
    for row_offset, row_values in enumerate(rows):
        for col_index in range(len(EXPECTED_HEADERS)):
            worksheet.write(
                start_row + row_offset,
                col_index,
                row_values[col_index] if col_index < len(row_values) else "",
            )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    workbook.save(str(output_path))


def main() -> int:
    parser = argparse.ArgumentParser(description="Fill .xls template using Python")
    parser.add_argument("--template", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--rows", required=True)
    args = parser.parse_args()

    template_path = Path(args.template)
    output_path = Path(args.output)
    rows_path = Path(args.rows)

    template_book, template_sheet = read_template_sheet(template_path)
    validate_headers(template_sheet)
    rows = load_rows(rows_path)
    write_output(output_path, template_book, template_sheet, rows)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

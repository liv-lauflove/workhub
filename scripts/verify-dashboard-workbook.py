from datetime import date
from io import BytesIO
import sys
from xml.etree import ElementTree
from zipfile import ZipFile


def inspect(archive, scenario):
    assert archive.testzip() is None, "Invalid XLSX archive"

    def xml(path):
        return ElementTree.fromstring(archive.read("xl/" + path))

    sheets = xml("workbook.xml").findall(".//{*}sheet")
    names = [sheet.get("name") for sheet in sheets]
    assert names == ["Ringkasan", "Beban Tim", "Daftar Tugas"], names
    summary, members, tasks = [
        xml(f"worksheets/sheet{i}.xml") for i in range(1, 4)
    ]
    for sheet in (summary, members, tasks):
        assert sheet.find(".//{*}f") is None, "Unexpected formula in exported data"
        assert sheet.find(".//{*}mergeCell") is not None, "Missing title layout"
    for sheet in (members, tasks):
        pane = sheet.find(".//{*}pane")
        assert pane is not None and pane.get("state") == "frozen", "Missing frozen header"

    strings = []
    if "xl/sharedStrings.xml" in archive.namelist():
        strings = [
            "".join(item.itertext()) for item in xml("sharedStrings.xml").findall("{*}si")
        ]

    def value(cell):
        raw = cell.findtext("{*}v")
        if cell.get("t") == "s":
            return strings[int(raw)]
        if cell.get("t") == "inlineStr":
            return "".join(cell.find("{*}is").itertext())
        return raw

    def values(sheet):
        return [value(cell) or "" for cell in sheet.findall(".//{*}c")]

    def cell_at(sheet, address):
        return sheet.find(f".//{{*}}c[@r='{address}']")

    styles = xml("styles.xml")
    formats = {
        fmt.get("numFmtId"): fmt.get("formatCode")
        for fmt in styles.findall(".//{*}numFmt")
    }
    cell_styles = styles.find("{*}cellXfs")

    def check_number(sheet, address, expected):
        cell = cell_at(sheet, address)
        assert cell is not None and cell.get("t", "n") == "n", address
        assert float(value(cell)) == expected, (address, value(cell), expected)
        return cell_styles[int(cell.get("s", 0))].get("numFmtId")

    assert any("Tim Uji" in s and "Q4 2026" in s for s in values(summary))
    if scenario == "empty":
        check_number(summary, "A5", 0)
        assert any("Belum ada anggota" in s for s in values(members))
        assert any("Belum ada tugas" in s for s in values(tasks))
        return

    check_number(summary, "A5", 2)
    check_number(members, "C4", -5)
    for sheet, address, fraction in [(summary, "C5", 0.5), (members, "D4", 1.25)]:
        fmt = check_number(sheet, address, fraction)
        assert fmt in ("9", "10") or "%" in formats.get(fmt, ""), (address, fmt)

    for address, expected in [("B4", "=1+1"), ("C4", "Riset & Uji")]:
        cell = cell_at(tasks, address)
        assert cell is not None and cell.get("t") in ("s", "inlineStr"), address
        assert value(cell) == expected, (address, value(cell), expected)

    for address, day in [("G4", date(2026, 12, 14)), ("H4", date(2026, 12, 8))]:
        serial_date = (day - date(1899, 12, 30)).days
        fmt = check_number(tasks, address, serial_date)
        assert fmt in ("14", "15", "16", "17") or "yy" in formats.get(fmt, "").lower()
    blank = cell_at(tasks, "G5")
    assert blank is None or value(blank) in (None, ""), "Expected a blank due date"


if __name__ == "__main__":
    with ZipFile(BytesIO(sys.stdin.buffer.read())) as workbook:
        inspect(workbook, sys.argv[1])

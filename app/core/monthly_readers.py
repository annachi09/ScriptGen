"""
Readings Hub - tab "Monthly readers" (RJ 2026-12-21).

RJ: "in the reading menu, create a new tab. Monthly readings from Readers. Here the main data will come from parsing the
data of EWA_GCGT_RE_ROUTE_INTERFACE.unload data. so we begin with re_route table, and to know the billing period, we check
the re_cycle. What i want is per billing period to get the reader and the meters he read, important also is the no read
code and if it is estimated or no. the itinerary (ext_route_ref)."  -> "readings hub" + include the reader's comment.

Source = what the Route App sent back, not the reading as OUC stored it after validation:
  OUC_COMMON_ADMIN.EWA_GCGT_RE_ROUTE_INTERFACE  one row per itinerary unload: ID_ROUTE, ID_READER, UNLOAD_DATE,
                                                UNLOAD_DATA (nvarchar(max) JSON), IND_PROCESS, IND_PROCESS_ERROR
    -> GCGT_RE_ROUTE.ID_ROUTE -> GCGT_RE_CYCLE.ID_CYCLE -> GCGT_RE_CYCLE.ID_BILLING_PERIOD   (the billing period)
    -> GCGT_RE_ROUTE.ID_ROUTE_MASTER -> GCGT_RE_ROUTE_MASTER.EXT_ROUTE_REF                 (the itinerary, e.g. 0202-SS07)
    -> ID_READER -> GCGT_RE_READER (NAME, READER_CODE)
  UNLOAD_DATA JSON: {idItinerary, user, totalTime, mpList: [{idMeasuringPoint, realReadSequence, latitude, longitude,
                     readingList: [{idReading, value, readingDate (epoch ms, UTC), noReadCode, indEstimate, indSelfRead,
                                    indZeroConsumption, comments, readersTries, ...}]}]}
    The JSON has no NISS / meter (idSectorSupply / niss are null), so: idMeasuringPoint -> GCGT_RE_MEASUREMENT_POINT
    -> ID_METER -> OUCW_ADMIN.GCGT_ME_DEVICE.SERIAL_NUM, and ID_SECTOR_SUPPLY -> GCCOM_SECTOR_SUPPLY.NISS.
    noReadCode -> GCGT_RE_NO_READ_CODE.COD_DEVELOP (NAME_TYPE, e.g. NRDCOD0006 Premises vacant).
  Parsed in SQL with OPENJSON (SQL Server 2019, compatibility level 150). readingDate is UTC: +3 h = Bahrain time
  (21:00 UTC = midnight local).

Live 2026-12-21, period 10000000240 (12-December 2026): 2,473 itineraries (1 interface row per route, ID_READER always
= GCGT_RE_ROUTE.ID_READER, 0 invalid JSON), 24 readers, 21,794 readings on 21,462 points; 14,980 with a value, 6,835 with
a no-read code, 5,715 estimated, 1,100 self-read. Itinerary summary ~1.1-1.5 s; one reader's meters (~1,000) < 1 s;
the whole month's detail 21,794 rows ~16 s (the transfer, not the parse) - so the page shows the summary first and
loads meters per reader / itinerary / search.

Definitions used by the page (one JSON reading = one row):
  read       value is not null
  no-read    noReadCode is not blank
  estimated  indEstimate = true
  self-read  indSelfRead = true
Pure logic: SELECT text only. Read only.
"""
from __future__ import annotations

UTC_OFFSET_HOURS = 3   # Bahrain

_FROM = """
FROM OUC_COMMON_ADMIN.EWA_GCGT_RE_ROUTE_INTERFACE i
JOIN OUC_COMMON_ADMIN.GCGT_RE_ROUTE r ON r.ID_ROUTE = i.ID_ROUTE
JOIN OUC_ADMIN.GCGT_RE_CYCLE c ON c.ID_CYCLE = r.ID_CYCLE"""

_JSON = """
CROSS APPLY OPENJSON(i.UNLOAD_DATA, '$.mpList')
  WITH (idMeasuringPoint bigint, realReadSequence int, readingList nvarchar(max) AS JSON) mp
CROSS APPLY OPENJSON(mp.readingList)
  WITH (idReading bigint, value float, readingDate varchar(20), noReadCode varchar(20), indEstimate bit,
        indSelfRead bit, indZeroConsumption bit, readersTries int, comments nvarchar(1000)) rd"""


def _int(v) -> int:
    return int(str(v).strip())


def _lst(values) -> str:
    return ", ".join("'" + str(v).replace("'", "''") + "'" for v in values)


def build_periods_query() -> str:
    """Billing periods that have Route App unloads, newest first (with routes / readers / last unload)."""
    return f"""
SELECT TOP 36 c.ID_BILLING_PERIOD, bp.PERIOD_NAME, COUNT(*) AS ITINERARIES, COUNT(DISTINCT i.ID_READER) AS READERS,
       MAX(i.UNLOAD_DATE) AS LAST_UNLOAD
{_FROM.strip()}
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_BILLING_PERIOD bp ON bp.ID_BILLING_PERIOD = c.ID_BILLING_PERIOD
GROUP BY c.ID_BILLING_PERIOD, bp.PERIOD_NAME
ORDER BY c.ID_BILLING_PERIOD DESC"""


def build_itinerary_summary_query(period_id: int) -> str:
    """One row per itinerary (route) of the period with its reader and counts. The page adds them up per reader and
    for the whole period (a measuring point belongs to one itinerary per period, so the sums do not double count)."""
    pid = _int(period_id)
    return f"""
SELECT g.ID_ROUTE, rm.EXT_ROUTE_REF, rm.ROUTE_DESC, r.STATUS AS ROUTE_STATUS, g.ID_READER, rdr.READER_CODE,
       rdr.NAME AS READER_NAME, g.UNLOAD_DATE, g.IND_PROCESS_ERROR, g.METERS, g.READINGS, g.READ_OK, g.NO_READ,
       g.ESTIMATED, g.SELF_READ, g.ZERO_CONS
FROM (
  SELECT i.ID_ROUTE, i.ID_READER, MAX(i.UNLOAD_DATE) AS UNLOAD_DATE, MAX(ISNULL(i.IND_PROCESS_ERROR, 0)) AS IND_PROCESS_ERROR,
         COUNT(DISTINCT mp.idMeasuringPoint) AS METERS, COUNT(*) AS READINGS,
         SUM(CASE WHEN rd.value IS NOT NULL THEN 1 ELSE 0 END) AS READ_OK,
         SUM(CASE WHEN ISNULL(rd.noReadCode, '') <> '' THEN 1 ELSE 0 END) AS NO_READ,
         SUM(CASE WHEN rd.indEstimate = 1 THEN 1 ELSE 0 END) AS ESTIMATED,
         SUM(CASE WHEN rd.indSelfRead = 1 THEN 1 ELSE 0 END) AS SELF_READ,
         SUM(CASE WHEN rd.indZeroConsumption = 1 THEN 1 ELSE 0 END) AS ZERO_CONS
  {_FROM.strip()}{_JSON}
  WHERE c.ID_BILLING_PERIOD = {pid} AND ISJSON(i.UNLOAD_DATA) = 1
  GROUP BY i.ID_ROUTE, i.ID_READER
) g
JOIN OUC_COMMON_ADMIN.GCGT_RE_ROUTE r ON r.ID_ROUTE = g.ID_ROUTE
LEFT JOIN OUC_COMMON_ADMIN.GCGT_RE_ROUTE_MASTER rm ON rm.ID_ROUTE_MASTER = r.ID_ROUTE_MASTER
LEFT JOIN OUC_COMMON_ADMIN.GCGT_RE_READER rdr ON rdr.ID_READER = g.ID_READER
ORDER BY rdr.NAME, rm.EXT_ROUTE_REF"""


def build_nrc_summary_query(period_id: int) -> str:
    """No-read codes used in the period, with their names and counts (for the summary chips)."""
    pid = _int(period_id)
    return f"""
SELECT x.NO_READ_CODE, nrc.NAME_TYPE AS NO_READ_NAME, x.READINGS, x.ESTIMATED
FROM (
  SELECT rd.noReadCode AS NO_READ_CODE, COUNT(*) AS READINGS, SUM(CASE WHEN rd.indEstimate = 1 THEN 1 ELSE 0 END) AS ESTIMATED
  {_FROM.strip()}{_JSON}
  WHERE c.ID_BILLING_PERIOD = {pid} AND ISJSON(i.UNLOAD_DATA) = 1 AND ISNULL(rd.noReadCode, '') <> ''
  GROUP BY rd.noReadCode
) x
LEFT JOIN OUC_COMMON_ADMIN.GCGT_RE_NO_READ_CODE nrc ON nrc.COD_DEVELOP = x.NO_READ_CODE
ORDER BY x.READINGS DESC"""


def build_reader_nrc_query(period_id: int) -> str:
    """RJ 2026-12-21 (Excel report): no-read codes per reader for the period (Summary sheet's "Top no-read codes")."""
    pid = _int(period_id)
    return f"""
SELECT x.ID_READER, x.NO_READ_CODE, nrc.NAME_TYPE AS NO_READ_NAME, x.READINGS
FROM (
  SELECT i.ID_READER, rd.noReadCode AS NO_READ_CODE, COUNT(*) AS READINGS
  {_FROM.strip()}{_JSON}
  WHERE c.ID_BILLING_PERIOD = {pid} AND ISJSON(i.UNLOAD_DATA) = 1 AND ISNULL(rd.noReadCode, '') <> ''
  GROUP BY i.ID_READER, rd.noReadCode
) x
LEFT JOIN OUC_COMMON_ADMIN.GCGT_RE_NO_READ_CODE nrc ON nrc.COD_DEVELOP = x.NO_READ_CODE
ORDER BY x.ID_READER, x.READINGS DESC"""


def build_meters_query(period_id: int, reader_id: int | None = None, route_id: int | None = None,
                       inputs: list[str] | None = None) -> str:
    """One row per reading the reader sent (JSON) for the period, narrowed to a reader, an itinerary (route) and / or
    searched values (NISS, meter serial, itinerary ref, reading id, measuring point id). No filter = the whole month."""
    pid = _int(period_id)
    where = [f"c.ID_BILLING_PERIOD = {pid}", "ISJSON(i.UNLOAD_DATA) = 1"]
    if reader_id not in (None, ""):
        where.append(f"i.ID_READER = {_int(reader_id)}")
    if route_id not in (None, ""):
        where.append(f"i.ID_ROUTE = {_int(route_id)}")
    if inputs:
        lst = _lst(inputs)
        where.append(f"(ss.NISS IN ({lst}) OR dv.SERIAL_NUM IN ({lst}) OR rm.EXT_ROUTE_REF IN ({lst})"
                     f" OR CAST(rd.idReading AS varchar(30)) IN ({lst}) OR CAST(mp.idMeasuringPoint AS varchar(30)) IN ({lst}))")
    return f"""
SELECT i.ID_READER, rdr.READER_CODE, rdr.NAME AS READER_NAME, i.ID_ROUTE, rm.EXT_ROUTE_REF, r.STATUS AS ROUTE_STATUS,
       i.UNLOAD_DATE, mp.idMeasuringPoint AS ID_MEASURING_POINT, mp.realReadSequence AS READ_SEQUENCE, dv.SERIAL_NUM, ss.NISS,
       rd.idReading AS ID_READING, rd.value AS READ_VALUE,
       DATEADD(HOUR, {UTC_OFFSET_HOURS}, DATEADD(SECOND, TRY_CAST(rd.readingDate AS bigint) / 1000, CAST('19700101' AS datetime2))) AS READING_DATE,
       NULLIF(rd.noReadCode, '') AS NO_READ_CODE, nrc.NAME_TYPE AS NO_READ_NAME, rd.indEstimate AS IND_ESTIMATE,
       rd.indSelfRead AS IND_SELF_READ, rd.indZeroConsumption AS IND_ZERO_CONSUMPTION, rd.readersTries AS READER_TRIES,
       NULLIF(LTRIM(RTRIM(rd.comments)), '') AS COMMENTS
{_FROM.strip()}
LEFT JOIN OUC_COMMON_ADMIN.GCGT_RE_ROUTE_MASTER rm ON rm.ID_ROUTE_MASTER = r.ID_ROUTE_MASTER
LEFT JOIN OUC_COMMON_ADMIN.GCGT_RE_READER rdr ON rdr.ID_READER = i.ID_READER{_JSON}
LEFT JOIN OUC_COMMON_ADMIN.GCGT_RE_MEASUREMENT_POINT m ON m.ID_MEASURING_POINT = mp.idMeasuringPoint
LEFT JOIN OUCW_ADMIN.GCGT_ME_DEVICE dv ON dv.ID_DEVICE = m.ID_METER
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY ss ON ss.ID_SECTOR_SUPPLY = m.ID_SECTOR_SUPPLY
LEFT JOIN OUC_COMMON_ADMIN.GCGT_RE_NO_READ_CODE nrc ON nrc.COD_DEVELOP = rd.noReadCode
WHERE {' AND '.join(where)}
ORDER BY rdr.NAME, rm.EXT_ROUTE_REF, mp.realReadSequence, rd.idReading"""

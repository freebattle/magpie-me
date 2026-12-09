const count = (value) => Number.isFinite(value) ? Math.max(0, value) : 0;

export function inputTokens(row) {
  return count(row.in) + count(row.cache_read) + count(row.cache_write);
}

export function cacheHit(value, input = value.input) {
  const fromCache = count(value.cache_read);
  const reportedInput = count(input) + fromCache + count(value.cache_write) - count(value.cache_unknown);
  return value.cache_unknown === true || reportedInput <= 0 ? null : Math.min(100, fromCache / reportedInput * 100);
}

export function cacheAnomaly(row) {
  const rate = cacheHit(row, row.in);
  return inputTokens(row) > 100_000 && rate !== null && rate < 40;
}

export function advanceScan(scan, data) {
  if (!Number.isSafeInteger(data?.total) || data.total < 0 || !Number.isSafeInteger(data.offset) || !Array.isArray(data.rows)) {
    throw new Error('invalid_gateway_response');
  }
  const expectedOffset = scan.boundary === null ? scan.offset : scan.offset - 1;
  if (data.offset !== expectedOffset) throw new Error('筛查期间请求记录发生变化');
  const total = scan.total === null ? data.total : scan.total;
  let start = 0;
  if (scan.previousTotal !== null) {
    const added = data.total - scan.previousTotal;
    if (added < 0 || added >= data.rows.length || JSON.stringify(data.rows[added]) !== scan.boundary) {
      throw new Error('筛查期间请求记录发生变化');
    }
    start = added + 1;
  }
  const batch = data.rows.slice(start, start + total - scan.scanned);
  const scanned = scan.scanned + batch.length;
  const offset = data.offset + data.rows.length;
  const complete = scanned >= total;
  if (!complete && (!batch.length || offset >= data.total)) throw new Error('筛查期间请求记录发生变化');
  const matched = batch.filter(cacheAnomaly);
  scan.rows.push(...matched);
  for (const row of matched) {
    if (row.priced && Number.isFinite(row.cost)) scan.cost += count(row.cost);
    else scan.unpriced++;
  }
  Object.assign(scan, { total, scanned, offset, complete, previousTotal: data.total });
  if (batch.length) scan.boundary = JSON.stringify(batch.at(-1));
}

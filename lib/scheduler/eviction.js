function oldest(a, b) {
    return a.lastUsed - b.lastUsed || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
const reliable = (n) => Number.isSafeInteger(n) && Number(n) > 0;
export function plan(candidates, requiredBytes, now, graceMs) {
    const rows = [...new Map(candidates.map((row) => [row.id, row])).values()].sort(oldest);
    if (!reliable(requiredBytes) || rows.some((row) => !reliable(row.bytes)))
        return rows.slice(0, 1);
    const recent = (row) => Number(row.lastUsed > now - graceMs);
    // Unknown reload times must not masquerade as zero-cost reloads.
    const priced = rows.every((row) => Number.isFinite(row.reloadMs) && Number(row.reloadMs) >= 0);
    const cost = (row) => (priced ? row.reloadMs : 0);
    const bySize = [...rows].sort((a, b) => b.bytes - a.bytes || cost(a) - cost(b));
    let capacity = 0;
    let count = 0;
    while (capacity < requiredBytes && count < rows.length)
        capacity += bySize[count++].bytes;
    if (capacity < requiredBytes)
        return [];
    // A large fleet is unusual locally. Cap the search at 2^16 subsets, retaining
    // the minimum instance count and minimum number of grace-period victims.
    if (rows.length > 16 && count > 1) {
        const cold = bySize.filter((row) => !recent(row)).slice(0, count);
        const hot = bySize.filter(recent);
        let needed = count - cold.length;
        let bytes = cold.concat(hot.slice(0, needed)).reduce((n, row) => n + row.bytes, 0);
        while (bytes < requiredBytes)
            bytes += hot[needed++].bytes - cold.pop().bytes;
        return cold.concat(hot.slice(0, needed)).sort(oldest);
    }
    // Stable LRU traversal breaks ties after grace, excess bytes and total reload cost.
    let best = [];
    let bestRecent = Infinity;
    let bestBytes = Infinity;
    let bestCost = Infinity;
    const chosen = [];
    function search(start, bytes, hot, reload) {
        if (hot > bestRecent)
            return;
        if (chosen.length === count) {
            if (bytes < requiredBytes)
                return;
            if (hot === bestRecent && (bytes > bestBytes || (bytes === bestBytes && reload >= bestCost)))
                return;
            best = chosen.slice();
            bestRecent = hot;
            bestBytes = bytes;
            bestCost = reload;
            return;
        }
        for (let i = start; i <= rows.length - (count - chosen.length); i++) {
            const row = rows[i];
            chosen.push(row);
            search(i + 1, bytes + row.bytes, hot + recent(row), reload + cost(row));
            chosen.pop();
        }
    }
    search(0, 0, 0, 0);
    return best;
}

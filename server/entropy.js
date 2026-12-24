/** Runs inside the existing sandbox; no extra Python packages or network needed. */
export const ENTROPY_SCRIPT = String.raw`
import collections, hashlib, json, math, os, stat, sys

target, root = sys.argv[1], sys.argv[3]
requested = int(sys.argv[2])
if not 256 <= requested <= 16777216:
    raise ValueError('windowSize must be between 256 and 16777216 bytes')
resolved = os.path.realpath(target)
if os.path.commonpath([resolved, root]) != root:
    raise ValueError('File must remain inside /workspace/input')
fd = os.open(target, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
with os.fdopen(fd, 'rb') as source:
    before = os.fstat(source.fileno())
    if not stat.S_ISREG(before.st_mode):
        raise ValueError('Entropy requires a regular file')
    if before.st_size == 0:
        raise ValueError('The file is empty; entropy is undefined')
    if before.st_size > 268435456:
        raise ValueError('Entropy analysis supports files up to 256 MiB')
    window = max(requested, math.ceil(before.st_size / 128))
    totals, points, digest = collections.Counter(), [], hashlib.sha256()
    def entropy(counts, size):
        return max(0.0, -sum((n / size) * math.log2(n / size) for n in counts.values()))
    offset = 0
    while offset < before.st_size:
        data = source.read(min(window, before.st_size - offset))
        if not data:
            raise ValueError('The file changed during entropy analysis; try again')
        counts = collections.Counter(data)
        totals.update(counts)
        digest.update(data)
        points.append([offset, round(entropy(counts, len(data)), 6)])
        offset += len(data)
    after = os.fstat(source.fileno())
    if before.st_size != after.st_size or before.st_mtime_ns != after.st_mtime_ns:
        raise ValueError('The file changed during entropy analysis; try again')
    print(json.dumps(dict(path=target, size=offset, sha256=digest.hexdigest(), requestedWindowSize=requested,
        windowSize=window, overallEntropy=round(entropy(totals, offset), 6), points=points)))
`;

export function entropyChart(result) {
  if (!result || !Number.isSafeInteger(result.size) || result.size <= 0 || !Number.isSafeInteger(result.windowSize) || result.windowSize < 256
      || !Number.isFinite(result.overallEntropy) || result.overallEntropy < 0 || result.overallEntropy > 8
      || !Array.isArray(result.points) || !result.points.length || result.points.length > 128) throw new Error('Invalid entropy results');
  const points = result.points;
  if (points.length !== Math.ceil(result.size / result.windowSize) || points.some((point, i) => !Array.isArray(point) || point.length !== 2
      || point[0] !== i * result.windowSize || !Number.isFinite(point[1]) || point[1] < 0 || point[1] > 8)) throw new Error('Invalid entropy windows');
  return {
    type: 'line', title: 'File entropy by offset', xLabel: 'File offset (bytes)', yLabel: 'Shannon entropy (bits/byte)',
    xFormat: 'hex', yMin: 0, yMax: 8,
    series: [{ name: 'Entropy', points }],
  };
}

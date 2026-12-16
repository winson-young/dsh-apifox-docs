import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { scanProject } from '../../lib/scan.js';
import { compareScans, controllerFile, createSample } from '../helpers/incremental-sample.js';

test('固定种子随机编辑 100 步，每步增量的完整结果、契约、指纹和差异摘要均与独立全量一致', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'apifox-oracle-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const workspace = join(home, '项目');
  const sample = await createSample(workspace, 6, 20);
  const cold = join(home, 'full');
  await mkdir(cold);
  const scan = (incremental) => scanProject({ workspace, incremental, storageHome: incremental ? home : cold,
    withBaselineCoverage: true, withProjectTitle: true });
  const file = (i) => join(workspace, controllerFile(i));
  const sameSize = file(2);
  const timestamp = new Date('2024-01-01T00:00:00Z');
  await utimes(sameSize, timestamp, timestamp);
  let previous = await scan(false);
  assert.equal(previous.endpoints.length, 6);
  assert.equal(previous.complete, true);
  compareScans(await scan(true), previous);

  let seed = 0xe92026;
  function pick(size) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * size);
  }
  const renamed = join(workspace, 'app/Http/Controllers/改名.php');
  const other = file(5);
  // 1、2、5 分别留给改名、等长替换和删除，避免打乱操作顺序后意外重建或触碰它们。
  const ordinary = () => pick(2) * 3;
  let moved = false, missing = false, added = false, flip = false;
  const actions = {
    controller: (step) => sample.controller(ordinary(), step),
    request: (step) => sample.request(pick(4), step),
    base: sample.base,
    checkout: sample.checkout,
    routes: () => sample.routes(added = !added),
    comment: (step) => appendFile(file(ordinary()), `// 无契约变化 ${step}\n`),
    touch: (step) => utimes(file(ordinary()), timestamp, new Date(timestamp.getTime() + step * 1000)),
    async rename() {
      await rename(moved ? renamed : file(1), moved ? file(1) : renamed);
      moved = !moved;
    },
    async removeOrRestore(step) {
      if (missing) await sample.controller(5, step);
      else await rm(other);
      missing = !missing;
    },
    async sameMetadata() {
      const before = await stat(sameSize);
      const text = await readFile(sameSize, 'utf8');
      await writeFile(sameSize, text.replace(/field_[01]/, flip ? 'field_0' : 'field_1'));
      flip = !flip;
      await utimes(sameSize, timestamp, timestamp);
      const after = await stat(sameSize);
      assert.equal(after.mtimeMs, before.mtimeMs);
      assert.equal(after.size, before.size);
    },
  };

  // 每轮不放回抽样，确保随机序列里每类操作都执行十次。
  let step = 0;
  for (let round = 0; round < 10; round++) {
    const remaining = Object.keys(actions);
    while (remaining.length) {
      const [name] = remaining.splice(pick(remaining.length), 1);
      await actions[name](++step);
      const actual = await scan(true);
      const expected = await scan(false);
      const { summary } = compareScans(actual, expected, previous);
      assert.equal(expected.metrics.cacheHits, 0);
      assert.ok(actual.metrics.cacheHits > 0, `第 ${step} 步 ${name} 没有复用任何文件`);
      if (name === 'routes') assert.equal(added ? summary.added : summary.removed, 1);
      if (['controller', 'request', 'base', 'checkout', 'sameMetadata'].includes(name)) assert.ok(summary.modified > 0, name);
      if (['comment', 'touch', 'rename'].includes(name)) assert.equal(summary.modified, 0, name);
      previous = expected;
    }
    const shadow = await scan('shadow');
    assert.equal(shadow.metrics.shadowMatch, true);
    compareScans(shadow, previous);
  }
  assert.equal(step, 100);
});

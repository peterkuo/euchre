// Gate 4: Isolated Targeted Mutation Testing (12 P0/P1 Mutants -> 100% KILLED)
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, cpSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = resolve('.');
const MUTANTS = [
  {
    name: 'M01_LeftBowerNotTrumpSuit',
    file: 'euchre-core.js',
    from: 'if (trump >= 0 && isLeftBower(cardId, trump)) return trump;',
    to: 'if (trump >= 0 && isLeftBower(cardId, trump)) return suitOf(cardId);'
  },
  {
    name: 'M02_RightLeftBowerSwapped',
    file: 'euchre-core.js',
    from: 'if (isRightBower(cardId, trump)) return 200;\n      if (isLeftBower(cardId, trump)) return 199;',
    to: 'if (isRightBower(cardId, trump)) return 199;\n      if (isLeftBower(cardId, trump)) return 200;'
  },
  {
    name: 'M03_SameColorSuitBroken',
    file: 'euchre-core.js',
    from: 'function sameColorSuit(suit) { return suit >= 0 && suit <= 3 ? (3 - suit) : -1; }',
    to: 'function sameColorSuit(suit) { return suit >= 0 && suit <= 3 ? ((suit + 1) & 3) : -1; }'
  },
  {
    name: 'M04_MarchPointsWrong',
    file: 'euchre-core.js',
    from: 'points: goingAlone ? 4 : 2,',
    to: 'points: goingAlone ? 4 : 1,'
  },
  {
    name: 'M05_LoneMarchPointsWrong',
    file: 'euchre-core.js',
    from: 'points: goingAlone ? 4 : 2,',
    to: 'points: goingAlone ? 2 : 2,'
  },
  {
    name: 'M06_EuchrePointsWrong',
    file: 'euchre-core.js',
    from: 'points: goingAlone ? r.euchreAlonePts : 2,',
    to: 'points: goingAlone ? r.euchreAlonePts : 1,'
  },
  {
    name: 'M07_StickDealerDisabled',
    file: 'euchre-core.js',
    from: 'if (state.rules.stickTheDealer && state.bidTurnCount === 3 && seat === state.dealer) {',
    to: 'if (false && state.rules.stickTheDealer && state.bidTurnCount === 3 && seat === state.dealer) {'
  },
  {
    name: 'M08_CanadianLonerNotForced',
    file: 'euchre-core.js',
    from: 'if (state.rules.canadianLoner && seat === partnerOf(state.dealer)) {\n        alone = true;\n      }',
    to: 'if (false && state.rules.canadianLoner && seat === partnerOf(state.dealer)) {\n        alone = true;\n      }'
  },
  {
    name: 'M09_Round2AllowsTurnedDownSuit',
    file: 'euchre-core.js',
    from: 'if (!Number.isInteger(suit) || suit < 0 || suit > 3 || suit === state.turnedDownSuit) {',
    to: 'if (!Number.isInteger(suit) || suit < 0 || suit > 3) {'
  },
  {
    name: 'M10_DiscardLeakInVisibleState',
    file: 'euchre-core.js',
    from: 'const knownDiscard = (isDealerSelf || isRoundDone) ? state.dealerDiscardCard : null;',
    to: 'const knownDiscard = state.dealerDiscardCard;'
  },
  {
    name: 'M11_FollowSuitIgnoresLeftBower',
    file: 'euchre-core.js',
    from: 'const follow = hand.filter(c => effectiveSuit(c, state.trump) === leadSuit);',
    to: 'const follow = hand.filter(c => suitOf(c) === leadSuit);'
  },
  {
    name: 'M12_GoingAloneStill4Players',
    file: 'euchre-core.js',
    from: 'const expectedPlayers = state.goingAlone ? 3 : 4;',
    to: 'const expectedPlayers = 4;'
  }
];

let killed = 0;
const workBase = mkdtempSync(join(tmpdir(), 'euchre-mut-'));
try {
  for (const m of MUTANTS) {
    const dir = join(workBase, m.name);
    cpSync(join(root, 'poker-cards.js'), join(dir, 'poker-cards.js'));
    cpSync(join(root, 'euchre-core.js'), join(dir, 'euchre-core.js'));
    cpSync(join(root, 'euchre-ai.js'), join(dir, 'euchre-ai.js'));
    cpSync(join(root, 'tools', 'test-differential.mjs'), join(dir, 'tools', 'test-differential.mjs'));
    cpSync(join(root, 'tools', 'test-properties.mjs'), join(dir, 'tools', 'test-properties.mjs'));

    const target = join(dir, m.file);
    const src = readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
    assert.ok(src.includes(m.from), `Mutant anchor missing for ${m.name}`);
    writeFileSync(target, src.replace(m.from, m.to));

    let failed = false;
    for (const t of ['tools/test-differential.mjs', 'tools/test-properties.mjs']) {
      try {
        execFileSync(process.execPath, [t], { cwd: dir, stdio: 'pipe', timeout: 15000 });
      } catch {
        failed = true;
        break;
      }
    }
    if (failed) {
      killed++;
    } else {
      console.error(`SURVIVED: ${m.name}`);
    }
  }
} finally {
  rmSync(workBase, { recursive: true, force: true });
}

assert.equal(killed, MUTANTS.length, `Only ${killed}/${MUTANTS.length} mutants killed`);
console.log(`PASS Gate 4 Mutation Testing: ${killed}/${MUTANTS.length} P0/P1 mutants KILLED (100%)`);

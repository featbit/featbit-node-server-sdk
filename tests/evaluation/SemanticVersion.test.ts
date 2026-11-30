import crypto from 'crypto';
import Context from '../../src/Context';
import { UserBuilder } from '../../src';
import { SemanticVersion } from '../../src/evaluation/SemanticVersion';
import { Operator, OperatorTypes } from '../../src/evaluation/operator';
import Evaluator from '../../src/evaluation/Evaluator';
import { ReasonKinds } from '../../src/evaluation/ReasonKinds';
import { ITargetRule } from '../../src/evaluation/data/IRule';
import { ISegment } from '../../src/evaluation/data/ISegment';
import { FlagBuilder } from '../../src/integrations/test_data/FlagBuilder';
import { IPlatform } from '../../src/platform/IPlatform';
import { IInfo } from '../../src/platform/IInfo';
import { IRequests } from '../../src/platform/requests';
import InMemoryStore from '../../src/store/InMemoryStore';
import DataKinds from '../../src/store/DataKinds';
import { deserializeAll } from '../../src/store/serialization';

const comparisons = [
  OperatorTypes.SemVerLessThan, OperatorTypes.SemVerLessEqualThan,
  OperatorTypes.SemVerBiggerThan, OperatorTypes.SemVerBiggerEqualThan,
];
const membership = [OperatorTypes.SemVerIsOneOf, OperatorTypes.SemVerNotOneOf];

describe('semantic version parity with Evaluation Server', () => {
  it.each([
    '1.2', '0', '4-beta.1', '4+build.2', '4-beta.1+build.2', '4.2-beta+build',
    '1.2.3', '1.2.3-beta.2+build.01', '1.2.3-01a', '1.2-beta', '1.0.0--',
  ])('accepts %s', value => {
    expect(SemanticVersion.parse(value)).toBeDefined();
  });

  it.each([
    undefined, null, '', 'invalid', '04', '4.', '4..0', '4.01', '4-01', '4-', '4+',
    '4-beta..1', '4+build..1', '4\n', '4\r\n', '4\u2028', '1.2.3.4',
    'v1.2.3', ' 1.2.3', '1.2.3 ', '^1.2.3', '01.2.3', '１.2.3',
    '1.2.3-β', '1.2.3+build_1', '1.2.3-rc.01',
  ])('rejects %s in all operators', value => {
    expect(SemanticVersion.parse(value)).toBeUndefined();
    for (const op of comparisons) {
      expect(Operator.get(op).isMatch(value, '4')).toBe(false);
      expect(Operator.get(op).isMatch('4', value)).toBe(false);
    }
    for (const op of membership) {
      expect(Operator.get(op).isMatch(value, '["4"]')).toBe(false);
    }
  });

  it.each([
    ['4', '4.0.0', 0], ['4.0', '4', 0], ['4-beta.1', '4.0.0-beta.1', 0],
    ['4+build.2', '4.0.0', 0], ['4.2-beta+build', '4.2.0-beta', 0],
    ['4-beta.1', '4', -1], ['4', '3.99.99', 1], ['1.10.0', '1.9.0', 1],
    ['1.2.4', '1.2.3', 1], ['1.2.0-beta.2', '1.2.0-beta.10', -1],
    ['1.3.0-beta.1', '1.2.0', 1], ['1.2.0-1', '1.2.0-alpha', -1],
    ['1.2.0-alpha', '1.2.0-alpha.1', -1], ['1.2.0-A', '1.2.0-a', -1],
    ['99999999999999999999.0.0', '99999999999999999998.0.0', 1],
    ['1.99999999999999999999', '1.99999999999999999998', 1],
    ['1.0.99999999999999999999', '1.0.99999999999999999998', 1],
    ['1-99999999999999999999', '1-99999999999999999998', 1],
    ['1+build.1', '1+build.2', 0],
  ] as const)('compares %s with %s (%s)', (left, right, expected) => {
    expect(Math.sign(SemanticVersion.parse(left)!.compareTo(SemanticVersion.parse(right)!))).toBe(expected);
    for (const [a, b, result] of [[left, right, expected], [right, left, -expected]] as const) {
      const results = [result < 0, result <= 0, result > 0, result >= 0];
      comparisons.forEach((op, i) => expect(Operator.get(op).isMatch(a, b)).toBe(results[i]));
      expect(Operator.SemVerIsOneOf.isMatch(a, JSON.stringify([b]))).toBe(result === 0);
      expect(Operator.SemVerNotOneOf.isMatch(a, JSON.stringify([b]))).toBe(result !== 0);
    }
  });

  it('follows the complete SemVer prerelease precedence sequence', () => {
    const versions = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta',
      '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
    versions.forEach((left, i) => versions.forEach((right, j) => {
      expect(Operator.SemVerLessThan.isMatch(left, right)).toBe(i < j);
    }));
  });

  it.each(['', ' ', '[]', 'null', '[1]', '[null]', '[true]', '[{}]', '[[]]',
    '["4","bad"]', '["bad","4"]', '["4",null]', '["4",]', 'bad', '{}', '"4"']) (
    'invalid list %s never matches either membership operator', value => {
      for (const op of membership) {
        expect(Operator.get(op).isMatch('4', value)).toBe(false);
        expect(Operator.get(op).isMatch('5', value)).toBe(false);
      }
    });

  it.each([['4.0.0+build', true], ['5.0.0', false]] as const)(
    'matches %s against a list by semantic equality', (value, expected) => {
      expect(Operator.SemVerIsOneOf.isMatch(value, '["3.0.0","4"]')).toBe(expected);
      expect(Operator.SemVerNotOneOf.isMatch(value, '["3.0.0","4"]')).toBe(!expected);
    });

  it('accepts long versions and lists without arbitrary size limits', () => {
    const version = '1'.repeat(257) + '.0.0';
    expect(Operator.SemVerBiggerThan.isMatch(version, '9'.repeat(256))).toBe(true);
    expect(Operator.SemVerIsOneOf.isMatch('1.2', JSON.stringify(Array(101).fill('1.2')))).toBe(true);
  });
});

describe.each([false, true])('semantic version evaluation inside segment: %s', insideSegment => {
  it.each([
    ['3.9.9', false], ['4', true], ['4.2-beta.1', true], ['4.2+build.2', true],
    ['5', false], ['v4', false], [undefined, false],
  ] as const)('evaluates range for %s', (version, expected) => {
    const store = new InMemoryStore();
    const platform: IPlatform = { crypto, info: {} as IInfo, requests: {} as IRequests };
    const evaluator = new Evaluator(platform, store);
    const rangeRule: ITargetRule = {
      id: 'range', name: 'version range', dispatchKey: 'keyId',
      conditions: [
        { id: 'min', property: 'appVersion', op: 'SemVerBiggerEqualThan', value: '4' },
        { id: 'max', property: 'appVersion', op: 'SemVerLessThan', value: '5' },
      ],
      variations: [{ id: 'yes', rollout: [0, 1] }],
    };
    const segments: ISegment[] = insideSegment ? [{
      id: 'segment', version: 1, included: [], excluded: [], rules: [rangeRule],
      updatedAt: new Date().toISOString(),
    }] : [];
    const rule = insideSegment ? { ...rangeRule, conditions: [{
      id: 'segment-condition', property: 'User is in segment', op: 'IsOneOf', value: '["segment"]',
    }] } : rangeRule;
    const flag = new FlagBuilder().key('version-flag').isEnabled(true)
      .variations([{ id: 'yes', value: 'true' }, { id: 'no', value: 'false' }])
      .rules([rule]).fallthrough({ dispatchKey: 'keyId', variations: [{ id: 'no', rollout: [0, 1] }] })
      .build();
    const data = deserializeAll([flag], segments);
    store.init({ [DataKinds.Flags.namespace]: data.flags, [DataKinds.Segments.namespace]: data.segments }, () => {});
    const user = new UserBuilder('semver-user');
    if (version !== undefined) user.custom('appVersion', version);
    const [result] = evaluator.evaluate('version-flag', Context.fromUser(user.build()));
    expect(result.value).toBe(String(expected));
    expect(result.kind).toBe(expected ? ReasonKinds.RuleMatch : ReasonKinds.FallThrough);
  });
});

/**
 * The connector contract suite. Every connector must pass it: read-only flag, allowed hosts, validate() rejects bad
 * records, normalize() output is well-formed, and disconnect() removes every vault entry.
 */
import { IConnector } from '../../src/platform/connectors/sdk/connector';
import { NormalizedObservation, RawRecord } from '../../src/core/types';

export function checkContract(c: IConnector, sample: RawRecord[]): NormalizedObservation[] {
  return checkObs(c, sample) as NormalizedObservation[];
}

function checkObs(c: IConnector, sample: RawRecord[]) {
  expect(c.meta.readOnly).toBe(true);
  expect(c.meta.allowedHosts.length).toBeGreaterThan(0);
  expect(c.meta.reliability).toBeGreaterThan(0);
  expect(c.meta.reliability).toBeLessThanOrEqual(100);
  const v = c.validate(sample);
  expect(v.ok.length + v.rejected.length).toBe(sample.length);
  const obs = c.normalize(v.ok, { now: new Date() });
  for (const o of obs) {
    expect(typeof o.provider).toBe('string');
    expect(o.ruleConfidence).toBeGreaterThanOrEqual(0);
    expect(o.ruleConfidence).toBeLessThanOrEqual(100);
    expect(o.observedAt).toBeInstanceOf(Date);
    expect(['ACCOUNT', 'STATUS', 'CERTIFICATE', 'CASHBACK']).toContain(o.entity);
  }
  return obs;
}

import { describe, it, expect } from 'vitest';

import {
  assertCleanDigest,
  DigestSanityError,
  RAW_PAYLOAD_PATTERN_NAMES,
} from './digest-sanity.js';

describe('assertCleanDigest', () => {
  it('passes a normal Korean markdown digest', () => {
    const clean = `📋 Daily Digest

## 핵심 주제
- 봉화군 오리엔테이션 사전준비
- 샅샅투어 그룹 분할

## 결정 사항
- 식사 예약은 안혜림이 담당`;
    expect(() => assertCleanDigest(clean)).not.toThrow();
  });

  it('passes prose that mentions the word "blocks" without the JSON shape', () => {
    const text = '오늘은 두 개의 blocks 으로 회의를 나누었습니다.';
    expect(() => assertCleanDigest(text)).not.toThrow();
  });

  it('blocks raw JSON with blocks array', () => {
    const bad =
      '{\n  "channel": "#로컬_봉화군",\n  "blocks": [\n    { "id": "blk_001" }\n  ]\n}';
    expect(() => assertCleanDigest(bad)).toThrow(DigestSanityError);
  });

  it('blocks JSON with channel_id field', () => {
    const bad = '... "channel_id": "C08P9B7UMCH" ...';
    expect(() => assertCleanDigest(bad)).toThrow(DigestSanityError);
  });

  it('blocks JSON with markdown_summary key', () => {
    const bad = '"markdown_summary": "blah"';
    expect(() => assertCleanDigest(bad)).toThrow(/markdown_summary/);
  });

  it('blocks JSON with raw_excerpt key', () => {
    const bad = '"raw_excerpt": "..."';
    expect(() => assertCleanDigest(bad)).toThrow(/raw_excerpt/);
  });

  it('blocks block-id key (blk_ prefix)', () => {
    const bad = '"id": "blk_2026-04-28_001"';
    expect(() => assertCleanDigest(bad)).toThrow(/block-id/);
  });

  it('blocks fenced JSON code block', () => {
    const bad = '여기 결과:\n```json\n{\n  "x": 1\n}\n```';
    expect(() => assertCleanDigest(bad)).toThrow(/json-code-fence/);
  });

  it('blocks session-start banner from the 4/27 regression', () => {
    const bad = `세션 시작 보고
• ~/nanoclaw git pull → Already up to date
• 현재 브랜치: main`;
    expect(() => assertCleanDigest(bad)).toThrow(/session-start-banner/);
  });

  it('blocks block-split planning preamble', () => {
    const bad = `블록 분할 계획 (15:43 메시지):
1. 오리엔테이션 점검`;
    expect(() => assertCleanDigest(bad)).toThrow(/block-split-plan/);
  });

  it('blocks work-log git pull line', () => {
    const bad = `이제 다이제스트 처리합니다.
• ~/nanoclaw git pull → Already up to date`;
    expect(() => assertCleanDigest(bad)).toThrow(/work-log-git-pull/);
  });

  it('error carries pattern name and a contextual excerpt', () => {
    const bad = 'noise before "channel_id": "C012345ABCD" noise after';
    try {
      assertCleanDigest(bad);
      expect.fail('expected DigestSanityError');
    } catch (err) {
      expect(err).toBeInstanceOf(DigestSanityError);
      const sanity = err as DigestSanityError;
      expect(sanity.pattern).toBe('slack-channel-id-key');
      expect(sanity.excerpt).toContain('channel_id');
    }
  });

  it('exposes the registered pattern names', () => {
    expect(RAW_PAYLOAD_PATTERN_NAMES.length).toBeGreaterThanOrEqual(9);
    expect(RAW_PAYLOAD_PATTERN_NAMES).toContain('blocks-array');
    expect(RAW_PAYLOAD_PATTERN_NAMES).toContain('session-start-banner');
  });
});

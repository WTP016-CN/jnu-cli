import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeJnuLocation, normalizeJnuScheduleText } from '../src/parsers/location.js';

test('maps all 14 JNU classroom and venue naming rules to full campus names', () => {
  const cases = [
    // 1. 番禺教学大楼xxx室 → 番禺校区教学楼xxx室
    ['番禺教学大楼214室', '番禺校区教学楼214室'],
    ['番禺教学大楼N201室', '番禺校区教学楼N201室'],
    // 2. 知识产权楼xxx室 → 番禺校区知识产权楼xxx室
    ['知识产权楼305室', '番禺校区知识产权楼305室'],
    // 3. 校本部教学大楼xxx室 → 石牌校区教学楼xxx室
    ['校本部教学大楼104室', '石牌校区教学楼104室'],
    ['校本部教学大楼508室', '石牌校区教学楼508室'],
    // 4. 教学楼xxx → 深圳校区教学楼xxx室
    ['教学楼101', '深圳校区教学楼101室'],
    ['教学楼B201', '深圳校区教学楼B201室'],
    ['教学楼305室', '深圳校区教学楼305室'],
    // 5. 体育场x → 深圳校区体育场x
    ['体育场1', '深圳校区体育场1'],
    ['体育场2', '深圳校区体育场2'],
    ['体育场一', '深圳校区体育场一'],
    // 6. 四楼报告厅 → 深圳校区报告厅
    ['四楼报告厅', '深圳校区报告厅'],
    // 7. （北京华文）xxx → 北京华文学院xxx
    ['（北京华文）101室', '北京华文学院101室'],
    ['（北京华文）主楼203', '北京华文学院主楼203'],
    ['(北京华文)302', '北京华文学院302'],
    // 8. 华文办xxx室 → 广园东校区办公楼xxx室
    ['华文办101室', '广园东校区办公楼101室'],
    ['华文办302室', '广园东校区办公楼302室'],
    // 9. 华文x教楼xxx → 广园东校区第x教学楼xxx室
    ['华文1教楼201', '广园东校区第1教学楼201室'],
    ['华文二教楼305', '广园东校区第二教学楼305室'],
    ['华文3教楼402室', '广园东校区第3教学楼402室'],
    // 10. 华文运动场x → 广园东校区第x运动场
    ['华文运动场1', '广园东校区第1运动场'],
    ['华文运动场二', '广园东校区第二运动场'],
    // 11. 珠xxx → 珠海校区xxx
    ['珠体育馆', '珠海校区体育馆'],
    ['珠田径场', '珠海校区田径场'],
    ['珠行政楼201室', '珠海校区行政楼201室'],
    // 12. 教xxx → 珠海校区教学楼xxx室
    ['教101', '珠海校区教学楼101室'],
    ['教205', '珠海校区教学楼205室'],
    ['教301A', '珠海校区教学楼301A室'],
    ['教101室', '珠海校区教学楼101室'],
    // 13. 阶梯x → 珠海校区阶梯x室
    ['阶梯1', '珠海校区阶梯1室'],
    ['阶梯一', '珠海校区阶梯一室'],
    ['阶梯2室', '珠海校区阶梯2室'],
    // 14. 实x（ABC）xxx（数字） → 珠海校区实验楼X区XXX室
    ['实A101', '珠海校区实验楼A区101室'],
    ['实B203', '珠海校区实验楼B区203室'],
    ['实C305', '珠海校区实验楼C区305室'],
    ['实a101', '珠海校区实验楼A区101室'],
    ['实B203室', '珠海校区实验楼B区203室'],
    ['实C305-1', '珠海校区实验楼C区305-1室']
  ];

  for (const [input, expected] of cases) {
    assert.equal(normalizeJnuLocation(input), expected, `expected "${input}" -> "${expected}"`);
    // Every mapped output must be idempotent.
    assert.equal(normalizeJnuLocation(expected), expected, `expected "${expected}" to be idempotent`);
  }
});

test('preserves trailing parenthetical annotations, multi-location lists, and unmatched values', () => {
  assert.equal(normalizeJnuLocation('番禺教学大楼214室（多媒体）'), '番禺校区教学楼214室（多媒体）');
  assert.equal(normalizeJnuLocation('教学楼201（机房）'), '深圳校区教学楼201室（机房）');
  assert.equal(normalizeJnuLocation('实A101(语音室)'), '珠海校区实验楼A区101室(语音室)');
  assert.equal(normalizeJnuLocation('华文运动场1（东）'), '广园东校区第1运动场（东）');
  assert.equal(normalizeJnuLocation('四楼报告厅（学术）'), '深圳校区报告厅（学术）');

  assert.equal(
    normalizeJnuLocation('番禺教学大楼214室,番禺教学大楼215室'),
    '番禺校区教学楼214室,番禺校区教学楼215室'
  );
  assert.equal(
    normalizeJnuLocation('实A101；教205'),
    '珠海校区实验楼A区101室；珠海校区教学楼205室'
  );
  assert.equal(normalizeJnuLocation('番禺教学大楼214,215室'), '番禺校区教学楼214,215室');

  // Guard against false positives and null/empty inputs
  assert.equal(normalizeJnuLocation(null), null);
  assert.equal(normalizeJnuLocation(undefined), null);
  assert.equal(normalizeJnuLocation('   '), null);
  assert.equal(normalizeJnuLocation('珠海校区图书馆'), '珠海校区图书馆');
  assert.equal(normalizeJnuLocation('华文办公楼101室'), '华文办公楼101室');
  assert.equal(normalizeJnuLocation('阶梯教室'), '阶梯教室');
  assert.equal(normalizeJnuLocation('实验楼A区101室'), '实验楼A区101室');
  assert.equal(normalizeJnuLocation('教师发展中心'), '教师发展中心');
  assert.equal(normalizeJnuLocation('曾宪梓科学馆201'), '曾宪梓科学馆201');
});

test('normalizeJnuScheduleText replaces embedded classroom tokens without altering schedule metadata', () => {
  assert.equal(
    normalizeJnuScheduleText('1-16周 星期一 第1节-第2节 番禺教学大楼201室'),
    '1-16周 星期一 第1节-第2节 番禺校区教学楼201室'
  );
  assert.equal(
    normalizeJnuScheduleText(
      '1-16周 星期一 第1节-第2节 实A101,1-16周 星期三 第3节-第4节 教205;1-8周 星期五 第5节-第6节 四楼报告厅'
    ),
    '1-16周 星期一 第1节-第2节 珠海校区实验楼A区101室,1-16周 星期三 第3节-第4节 珠海校区教学楼205室;1-8周 星期五 第5节-第6节 深圳校区报告厅'
  );
  assert.equal(
    normalizeJnuScheduleText('1-16周 星期二 第1节-第2节 （北京华文） 201室'),
    '1-16周 星期二 第1节-第2节 北京华文学院201室'
  );
  assert.equal(
    normalizeJnuScheduleText('1-16周 星期一 第1节-第2节'),
    '1-16周 星期一 第1节-第2节'
  );
  assert.equal(normalizeJnuScheduleText(null), null);
});

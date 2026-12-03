const test = require('node:test');
const assert = require('node:assert/strict');
const {gasTurn,gasCondition,gasChanged,GAS_NOTICE,withGasNotice} = require('../src/chat/gas-policy.js');
test('12-03 gas: explicit restriction, unknown, release and hypothetical questions differ',()=>{
  for(const s of ['가스도 불가능해','가스 사용 불가능합니다','가스 사용이 불가능해요','가스 사용 금지입니다','가스를 못 써요','가스 없이 진행해야 해요','가스 사용 불가인데 진행 가능할까요?','Gas is not allowed.']) assert.equal(gasTurn(s),'no',s);
  for(const s of ['가스 사용 가능해요','가스 제한 없어요','가스 사용 불가 아닙니다','No gas restrictions.']) assert.equal(gasTurn(s),'yes',s);
  for(const s of ['가스 사용 여부 확인 중입니다','가스 사용 가능 여부는 아직 모르겠어요']) assert.equal(gasTurn(s),'unknown',s);
  for(const s of ['가스 사용 불가하면 어떻게 진행해요?','가스 사용 불가 시 가능한 메뉴가 있나요?','가스 사용이 불가능한가요?','가스 사용 가능한가요?','전기 사용 불가능합니다','If gas is not allowed, what can we order?']) assert.equal(gasTurn(s),undefined,s);
  assert.equal(gasCondition(['가스 사용 불가입니다','전기 사용 가능해요','가스 사용 가능한가요?']),'no');
  assert.equal(gasCondition(['가스 사용 불가입니다','가스 사용 가능해요']),'yes');
  assert.equal(gasChanged(['가스 사용 불가입니다','가스 사용 가능해요']),true);
  assert.equal(gasChanged(['가스 사용 불가입니다','가스 사용 불가입니다']),false);
  assert.equal(gasChanged(['가스 사용 불가입니다','전기 사용 가능해요']),false);
});
test('12-03 gas: guidance on restriction or conditional question, not on unrelated turn',()=>{
  assert.match(withGasNotice('네.', ['가스 사용 불가입니다']),/전기로만 진행.*메뉴에 제한/);
  assert.match(withGasNotice('네.', ['가스 사용 불가 시 어떻게 진행해요?']),/메뉴에 제한/);
  assert.equal(withGasNotice('네.', ['가스 사용 불가입니다','시간은 14시입니다']), '네.');
  assert.equal(withGasNotice('네.', ['가스 사용 불가입니다','가스 사용 가능해요']), '네.');
  assert.equal(withGasNotice('네.\n\n'+GAS_NOTICE.ko,['가스 사용 불가입니다']), '네.\n\n'+GAS_NOTICE.ko);
  const tail='연락처를 남겨주세요.';
  assert.ok(withGasNotice('네.\n\n'+tail,['가스 사용 금지입니다'],false,tail).endsWith(tail));
});

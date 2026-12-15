const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = html.split('// [quick-review:start]')[1].split('// [quick-review:end]')[0];
const q = {contact:{name:'시험 담당자',phone:'010-5555-0199'}, items:[{name:'커피',qty:300}], region:'서울·경기남부',loc:'미정',elecOk:false,startH:22,endH:1,sides:{좌:true,우:false},xbannerQty:2,stickerBundles:1,sectorQty:0,monitorQty:1,offMenu:'별도 음료',inquiry:'<문의>'};
const load = (document, window = {}) => new Function('document','window','won',source+'\nreturn {quickReviewRows,confirmQuickReview};')(document,window,n=>n+'원');

test('견적 확인 창은 실제 신청 데이터·다음 날 배식·추가 옵션·조정 수량을 표시', () => {
  const {quickReviewRows}=load({});
  const rows=Object.fromEntries(quickReviewRows(q,['최소 수량 조정'],'시험 주소'));
  assert.equal(rows['메뉴·수량'],'커피 300인분');
  assert.equal(rows['배식 시간'],'22:00 ~ 다음 날 01:00');
  assert.equal(rows['기본 현수막'],'상단·중앙 (서비스)');
  assert.equal(rows['추가 제작 현수막'],'좌측');
  assert.equal(rows['추가 옵션'],'X배너 2개\n컵홀더 스티커 1000장\n스탠바이미 1대');
  assert.equal(rows['연락처'],q.contact.phone);
  assert.equal(rows['문의사항'],'<문의>');
  assert.match(rows['상세 장소 (추가 제출)'],/최초 요청에는 포함되지 않/);
  assert.equal(rows['자동 조정 안내'],'최소 수량 조정');
});

test('확인 창은 확인만 승인하고 수정 및 Esc 종료는 취소', async () => {
  function node(){return {children:[],textContent:'',replaceChildren(){this.children=[]},append(...x){this.children.push(...x)}}}
  const fields=node(),total=node();
  let close,shown=0;
  const dialog={returnValue:'',addEventListener(name,fn,opts){assert.equal(name,'close');assert.equal(opts.once,true);close=fn},showModal(){shown++}};
  const d={getElementById(id){return {quickReview:dialog,quickReviewFields:fields,quickReviewTotal:total}[id]},createElement:node,createTextNode:t=>({textContent:t})};
  const {confirmQuickReview}=load(d);
  for(const value of ['cancel','','confirm']){
    const p=confirmQuickReview(q,{subtotal:1000000},true,[],'');
    assert.equal(dialog.returnValue,'');
    dialog.returnValue=value;close();
    assert.equal(await p,value==='confirm');
  }
  assert.equal(shown,3);
  assert.equal(total.children[1].textContent,'1000000원');
  const p=confirmQuickReview(q,{subtotal:1000000},false,[],'');dialog.returnValue='cancel';close();await p;
  assert.equal(total.children[1].textContent,'담당자 확인 후 금액 안내');
});

test('확인 승인 전 본견적 전송 금지, 추가 선택만 불투명 강조', () => {
  const handler=html.split("document.getElementById('calc').onclick=async()=>{")[1].split('</script>')[0];
  const guard=handler.indexOf('if(!approved) return;');
  assert.ok(guard>handler.indexOf('await confirmQuickReview'));
  for(const send of ['sendOwnerAlert(', 'quickFlow(']) assert.ok(handler.indexOf(send)>guard,send);
  assert.match(html,/\.zonebtn\.on:not\(\.locked\)\{background:#003892/);
  assert.match(html,/\.poschip\.on:not\(\.locked\)\{background:#003892/);
  assert.match(html,/class="zonebtn on locked"/);
  assert.match(html,/aria-pressed="false" data-selected-label="좌측 선택"/);
});

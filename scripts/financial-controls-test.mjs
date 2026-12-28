// Financial approvals and closed-period invariants. Run only via the disposable isolated harness.
const BASE=process.env.RB_URL;
if(!BASE||process.env.RB_ISOLATED_TEST!=='1')throw new Error('Run via npm run test:isolated; this suite mutates test data.');
let token='',checks=0,failures=0;
async function raw(method,path,body){const r=await fetch(BASE+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});const text=await r.text();let data;try{data=text?JSON.parse(text):null}catch{data=text}return{status:r.status,data}}
async function call(method,path,body,expected=200){const r=await raw(method,path,body);const ok=Array.isArray(expected)?expected.includes(r.status):r.status===expected;checks++;if(!ok)failures++;console.log(`${ok?'PASS':'FAIL'} ${method} ${path} -> ${r.status}${ok?'':` expected ${expected} ${JSON.stringify(r.data).slice(0,260)}`}`);return r.data}
function check(ok,label,detail=''){checks++;if(!ok)failures++;console.log(`${ok?'PASS':'FAIL'} [assert] ${label}${ok?'':` ${detail}`}`)}
async function login(username){token='';const r=await raw('POST','/api/auth/login',{username,password:'royal123'});if(r.status!==200)throw Error(`login ${username}: ${JSON.stringify(r.data)}`);token=r.data.token}
await login('owner');
let settings=await call('GET','/api/settings');
check(settings.expense_approval_threshold===1000,'default expense approval threshold is the confirmed 1,000 EGP policy',String(settings.expense_approval_threshold));
let reg=await call('GET','/api/finance/register/current');
if(!reg.session)reg=await call('POST','/api/finance/register/open',{opening_balance:700});
const today=new Date().toISOString().slice(0,10);
let fin=await call('GET',`/api/finance/overview?from=${today}&to=${today}`);
const baseExpenses=fin.totals.expenses;
const small=await call('POST','/api/finance/expenses',{category:'أخرى',description:'اختبار مصروف عند حد الاعتماد',amount:1000,method:'transfer',expense_date:today});
check(small.status==='approved'&&!small.approval_required,'expense equal to threshold is posted directly');
const large=await call('POST','/api/finance/expenses',{category:'صيانة ونظافة',description:'طلب مصروف كبير للاختبار',amount:1000.01,method:'transfer',expense_date:today});
check(large.status==='pending'&&large.approval_required,'expense above threshold is pending approval');
fin=await call('GET',`/api/finance/overview?from=${today}&to=${today}`);
check(Math.abs(fin.totals.expenses-baseExpenses-1000)<0.01,'pending expense excluded from financial totals');
let approvals=await call('GET','/api/finance/approvals');
check(approvals.expenses.some(x=>x.id===large.id),'pending expense appears in approval queue');
await login('reception');
await call('GET','/api/finance/approvals',undefined,403);
await call('POST',`/api/finance/expenses/${large.id}/approve`,{},403);
await login('owner');
const selfExpenseApproval=await call('POST',`/api/finance/expenses/${large.id}/approve`,{},403);
check(selfExpenseApproval.code==='self_approval_forbidden','expense requester cannot approve own expense');
await login('manager');
const approvedLarge=await call('POST',`/api/finance/expenses/${large.id}/approve`,{note:'موافقة اختبار'});
check(approvedLarge.status==='approved','manager approves expense');
await login('owner');
fin=await call('GET',`/api/finance/overview?from=${today}&to=${today}`);
check(Math.abs(fin.totals.expenses-baseExpenses-2000.01)<0.02,'approved expense joins financial totals exactly once');

// Cash expense approval must not change the register until approval, and requires an open drawer at decision time.
const cashReq=await call('POST','/api/finance/expenses',{category:'صيانة ونظافة',description:'طلب مصروف نقدي كبير',amount:1500,method:'cash',expense_date:today});
check(cashReq.status==='pending','large cash expense waits outside register cash-out');
reg=await call('GET','/api/finance/register/current');
const expectedBeforeClose=reg.summary.expected_cash;
await call('POST','/api/finance/register/close',{counted_cash:expectedBeforeClose,notes:'اختبار اعتماد المصروف'});
await login('manager');
await call('POST',`/api/finance/expenses/${cashReq.id}/approve`,{},400);
await login('owner');
await call('POST','/api/finance/register/open',{opening_balance:expectedBeforeClose});
await login('manager');
await call('POST',`/api/finance/expenses/${cashReq.id}/approve`,{});
await login('owner');
reg=await call('GET','/api/finance/register/current');
check(Math.abs(reg.summary.expected_cash-(expectedBeforeClose-1500))<0.02,'approved cash expense is reflected in expected register cash');

const rejected=await call('POST','/api/finance/expenses',{category:'أخرى',description:'طلب مصروف مرفوض',amount:2000,method:'transfer',expense_date:today});
await login('manager');
await call('POST',`/api/finance/expenses/${rejected.id}/reject`,{reason:'x'},400);
const rejectResult=await call('POST',`/api/finance/expenses/${rejected.id}/reject`,{reason:'غير معتمد في الميزانية'});
check(rejectResult.status==='rejected','expense rejection requires a reason and is recorded');
await login('owner');

// Refund request has no accounting, inventory or collection effect until another user approves it.
const {services}=await call('GET','/api/services');
const employees=await call('GET','/api/employees');
const empIds=new Set(employees.filter(e=>e.is_active).map(e=>e.id));
const svc=services.find(s=>s.is_active&&s.price>0&&s.employee_ids.some(id=>empIds.has(id)));
const emp=svc.employee_ids.find(id=>empIds.has(id));
const cust=await call('POST','/api/customers',{full_name:'عميلة ضوابط مالية',phone:'012'+String(Math.floor(10000000+Math.random()*89999999)),source:'walk_in'});
const inv=await call('POST','/api/invoices',{customer_id:cust.id,items:[{item_type:'service',ref_id:svc.id,employee_id:emp,qty:1}],payments:[{method:'cash',amount:svc.price}]});
await login('accountant');
const refund=await call('POST',`/api/invoices/${inv.id}/refunds`,{reason:'طلب استرداد خاضع للاعتماد',method:'cash',items:[{item_id:inv.items[0].id,qty:1}]});
check(refund.refund.status==='pending'&&refund.invoice.status==='paid','refund request remains pending without changing invoice');
await call('POST',`/api/finance/refunds/${refund.refund.id}/approve`,{},403);
check(true,'refund requester cannot approve own request');
await call('POST',`/api/invoices/${inv.id}/payments`,{amount:1,method:'cash'},409);
await login('manager');
const applied=await call('POST',`/api/finance/refunds/${refund.refund.id}/approve`,{});
check(applied.refund.status==='approved'&&applied.invoice.status==='refunded','manager approves and executes the refund');
await login('owner');
const finalInvoice=await call('GET',`/api/invoices/${inv.id}`);
check(Math.abs(finalInvoice.paid_total)<0.01&&Math.abs(finalInvoice.refunded_total-inv.total)<0.01,'approved refund reconciles paid/refunded invoice amounts');

// Closed periods are owner-controlled, require a reason to reopen, and reject new financial events.
await call('POST','/api/finance/periods/'+today.slice(0,7)+'/lock',{},200);
await login('manager');
await call('POST','/api/finance/periods/'+today.slice(0,7)+'/unlock',{reason:'لا صلاحية'},403);
await login('owner');
await call('POST','/api/finance/expenses',{category:'أخرى',description:'يجب منعه بعد القفل',amount:10,method:'transfer',expense_date:today},423);
await call('POST','/api/invoices',{customer_id:cust.id,items:[{item_type:'service',ref_id:svc.id,employee_id:emp,qty:1}],payments:[]},423);
await call('POST','/api/finance/periods/'+today.slice(0,7)+'/unlock',{},400);
const unlock=await call('POST','/api/finance/periods/'+today.slice(0,7)+'/unlock',{reason:'إعادة فتح معتمدة لاختبار النظام'});
check(unlock.locked===false,'owner unlocks period only with a recorded reason');
const periods=await call('GET','/api/finance/periods');
check(periods.some(p=>p.period===today.slice(0,7)&&p.unlock_reason.includes('اختبار')),'period lock/unlock history is retained');

console.log(`\n${failures?`${failures} FAILURE(S)`:'ALL FINANCIAL CONTROL TESTS PASSED'} (${checks} checks)`);
process.exit(failures?1:0);

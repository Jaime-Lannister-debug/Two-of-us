import {money,decimal,parseMoney,bookToday} from './money.js';
import {esc} from '../core/dom.js';

export async function budgetPanel(host,state,data){
  const box=document.createElement('section'),date=state.month+'-01';
  host.prepend(box);
  async function show(args={}){
    try{
      const {plan,balance}=await data.rpc('life_month',{p_date:date,...args});
      if(!box.isConnected)return;
      const diff=BigInt(balance);
      const tip=plan?.skip?'无需结算':diff>0n?'对方应补给我 '+money(diff):diff<0n?'我应补给对方 '+money(-diff):'已平衡';
      box.innerHTML=`<h3>月预算与共同收支</h3><p>共同收支净差 · ${tip}</p>
       <p>${plan?.amount!=null?'预算剩余 '+money(BigInt(plan.amount)-BigInt(state.report.current.expense)):'未设置月预算'}</p>
       <form class="social-actions"><input aria-label="本月总支出预算" required inputmode="decimal" placeholder="本月总支出预算" value="${plan?.amount!=null?decimal(plan.amount):''}">
       <button class="btn">保存预算</button><button class="btn secondary" type="button">${plan?.skip?'显示结算':'无需结算'}</button></form><small role="status"></small>`;
      box.querySelector('form').onsubmit=e=>{
        e.preventDefault();
        try{void show({p_budget:parseMoney(box.querySelector('input').value,true)})}
        catch(e){box.querySelector('small').textContent=e.message}
      };
      box.querySelector('button[type=button]').onclick=()=>void show({p_skip:!plan?.skip});
    }catch(e){box.textContent='预算暂不可用：'+e.message}
  }
  await show();
}

// 仅将本人上月的重复账目作为模板，必须手动确认，绝不复制凭证或自动扣款。
export async function recurringPanel(host,state,app,editor){
  const month=bookToday().slice(0,7);
  if(state.filters.month!==month)return;
  const today=new Date(month+'-01T00:00:00Z');
  today.setUTCMonth(today.getUTCMonth()-1);
  const box=document.createElement('div');
  host.prepend(box);
  try{
    const templates=[];
    for(let start=0;;start+=100){
      const {data,error}=await app.state.cloud.from('ledger_entries').select('*,ledger_allocations(*)')
        .eq('shared_id',app.config.SHARED_ID).eq('created_by',app.state.cloudUser.id).eq('recurring',true).is('deleted_at',null)
        .gte('occurred_on',today.toISOString().slice(0,10)).order('id').range(start,start+99);
      if(error)throw error;
      if(!box.isConnected)return;
      templates.push(...data);if(data.length<100)break;
    }
    const items=templates.filter(e=>e.occurred_on<month+'-01'&&!templates.some(t=>t.occurred_on>=month+'-01'&&t.description===e.description&&t.kind===e.kind&&t.category_id===e.category_id));
    box.innerHTML=items.map(e=>`<button class="chip">本月待确认 · ${esc(e.description)} ${money(e.amount_minor)}</button>`).join('');
    box.querySelectorAll('button').forEach((b,i)=>b.onclick=()=>editor.open({...items[i],allocations:items[i].ledger_allocations},true));
  }catch{box.textContent='暂时无法读取上月重复账目。'}
}

import {esc} from '../core/dom.js';
import {money} from '../ledger/money.js';
export async function reviews(app,item,host){
  const s=app.state;
  if(!s.cloud?.rpc || !s.together.member || item.cat==='intimacy')return;
  const box=document.createElement('section');
  host.append(box);
  const args={p_space:app.config.SHARED_ID};
  async function draw(values={}){
    try{
      const trip=item.cat==='travel';
      const {data,error}=await s.cloud.rpc(trip?'life_trip':'life_rate',
        trip?{...args,p_trip:item.id}:{...args,p_item:item.id,...values});
      if(!box.isConnected)return;
      if(error)throw error;
      if(trip){box.textContent='旅行共同支出 · '+money(data);return}
      const mine=data.find(r=>r.author===s.cloudUser.id);
      box.innerHTML=`<h3>两个人的评价 · ${data.length===2?'平均 '+((Number(data[0].stars)+Number(data[1].stars))/2).toFixed(2):'等待两份评分'}</h3>
      ${data.map(r=>`<p>${esc(app.actions.personLabel(r.author))} · ★ ${esc(r.stars)}　${esc(r.opinion)}</p>`).join('')}
      <form class="social-actions"><input type="number" aria-label="我的评分" min="0" max="10" step="0.1" required placeholder="评分 0–10" value="${esc(mine?.stars)}">
      <textarea aria-label="我的评价" maxlength="1000" placeholder="我的评价">${esc(mine?.opinion)}</textarea><button class="btn">保存我的评价</button></form>`;
      box.querySelector('form').onsubmit=e=>{
        e.preventDefault();
        void draw({p_rating:box.querySelector('input').value,p_text:box.querySelector('textarea').value});
      };
    }catch(e){box.textContent='读取或保存失败：'+e.message}
  }
  await draw();
}

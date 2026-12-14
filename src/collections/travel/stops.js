import { $, esc } from '../../core/dom.js';
import { coordinate } from '../../core/numbers.js';

export function validStops(values){
  return Array.isArray(values)?values.filter(p=>p && typeof p.name==='string'&&coordinate(p.lat,90)!==undefined&&coordinate(p.lng,180)!==undefined)
    .slice(0,30).map(p=>({name:p.name.slice(0,160),lat:Number(p.lat),lng:Number(p.lng)})):[];
}

export function stopsEditor(item,app){
  const place=$('[name=place]');
  const host=document.createElement('div');
  host.className='field full';
  $('#hotelEditor').before(host);
  host.innerHTML='<div class="social-actions"><button class="btn secondary" type="button" id="citySearch">搜索目的地</button><button class="btn secondary" type="button" id="addStop">加入途经站</button></div><small>仅搜索时发送目的地名称 · Open-Meteo / GeoNames</small><div id="cityResults" role="status"></div><div id="stopsList"></div><input type="hidden" name="stopsJSON">';
  const points=validStops(item.stops),results=$('#cityResults');
  function draw(){
    const list=$('#stopsList');
    $('[name=stopsJSON]').value=JSON.stringify(points);
    list.innerHTML=points.map((p,i)=>`<button type="button" class="chip">${i+1}. ${esc(p.name)} ×</button>`).join('');
    list.querySelectorAll('button').forEach((b,i)=>b.onclick=()=>{points.splice(i,1);draw()});
  }
  function append(p){
    if(points.length>=30){results.textContent='最多 30 个途经站';return}
    points.push(p);draw();
  }
  $('#addStop').onclick=()=>{
    const point=validStops([{name:place.value.trim(),lat:$('[name=lat]').value,lng:$('[name=lng]').value}])[0];
    if(!point?.name){results.textContent='请先填写地点和坐标，或搜索城市。';return}
    append(point);
  };
  $('#citySearch').onclick=async e=>{
    const q=place.value.trim();
    if(!q){results.textContent='先在目的地填写城市名';return}
    const button=e.currentTarget;
    button.disabled=true;results.textContent='查找中…';
    try{
      const url=new URL('https://geocoding-api.open-meteo.com/v1/search');
      url.search=new URLSearchParams({name:q,count:'5',language:'zh'});
      const res=await app.services.fetch(url.href,{credentials:'omit',signal:AbortSignal.timeout(10000)});
      if(!res.ok)throw Error();
      const data=await res.json();
      if(!host.isConnected)return;
      results.textContent=data.results?.length?'':'未找到城市，可手动填写坐标。';
      for(const r of data.results||[]){
        const p={name:r.name,lat:r.latitude,lng:r.longitude};
        const row=document.createElement('p');
        row.textContent=[p.name,r.admin1,r.country].filter(Boolean).join(' · ');
        for(const text of ['设为目的地','加入路线']){
          const b=document.createElement('button');b.type='button';b.className='chip';b.textContent=text;
          b.onclick=()=>{
            if(text==='加入路线')return append(p);
            place.value=p.name;$('[name=lat]').value=p.lat;$('[name=lng]').value=p.lng;
            results.textContent='已定位 '+p.name;
          };
          row.append(b);
        }
        results.append(row);
      }
    }catch{results.textContent='搜索失败，可手动填坐标或在地图选点。'}
    finally{button.disabled=false}
  };
  draw();
}

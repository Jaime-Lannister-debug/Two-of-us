// 独立 PostgreSQL 验证账本真实 SQL，绝不连接正式项目。
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const db=new PGlite();await db.waitReady;
const A='00000000-0000-4000-8000-000000000001',B='00000000-0000-4000-8000-000000000002',C='00000000-0000-4000-8000-000000000003',space='test-space';
const sql=name=>readFile(new URL('../supabase/'+name,import.meta.url),'utf8');
const uuid=()=>crypto.randomUUID();
try{
 await db.exec(`create role anon;create role authenticated;create schema auth;create schema private;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;grant usage on schema auth,private to authenticated;create publication supabase_realtime;create table public.shared_items(id uuid primary key default gen_random_uuid(),content text,shared_id text,created_by uuid default auth.uid(),created_at timestamptz default now());insert into auth.users values('${A}'),('${B}'),('${C}');`);
 await db.exec(await sql('02-option-b-members.sql'));await db.exec(await sql('04-shared-profiles.sql'));
 await db.exec(`insert into public.shared_members values('${space}','${A}'),('${space}','${B}');insert into public.shared_profiles(shared_id,user_id,nickname) values('${space}','${A}','小甲'),('${space}','${B}','小乙');`);
 const migration=await sql('07-ledger.sql');await db.exec(migration);await db.exec(migration);
 const login=async id=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);await db.exec('set role authenticated')};
 const rpc=async(name,args)=>Object.values((await db.query(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')})`,args)).rows[0])[0];
 await db.exec('grant select,insert,delete on public.shared_items to authenticated');
 for(const f of ['05-together-features','06-milestone-notifications','08-ledger-purpose','09-milestone-memories','10-life','10-life'])await db.exec(await sql(f+'.sql'));
 await login(A);
 const m=uuid(),item=uuid();
 await db.query("insert into public.shared_items(id,content,shared_id) values($1,'收藏',$2)",[item,space]);
 await db.query("insert into public.milestones(shared_id,title,date) values($1,'纪念','2020-01-01')",[space]);
 const parent=(await db.query('select id from public.milestones')).rows[0].id;
 await rpc('save_milestone_memory',[space,parent,m,0,'2020-01-01','活动','感想','[]']);
 const doc=await rpc('life_backup',[space]);
 await db.exec('delete from public.milestones;delete from public.shared_items');
 await login(C);await assert.rejects(rpc('life_bin',[space]));await assert.rejects(rpc('life_backup',[space]));
 await login(B);const bin=await rpc('life_bin',[space]);assert.equal(bin.length,2);
 await rpc('life_bin',[space,bin.find(x=>x.kind==='milestones').id]);
 assert.equal((await db.query('select * from public.milestone_memories')).rows[0].id,m);
 await assert.rejects(rpc('life_backup',[space,JSON.stringify(doc)]));
 await login(A);await assert.rejects(rpc('life_backup',[space,JSON.stringify({...doc,version:3})]));
 assert.equal((await rpc('life_backup',[space,JSON.stringify(doc)])).restored,1);
 assert.equal((await rpc('life_backup',[space,JSON.stringify(doc)])).restored,0);
 await db.exec("reset role;update private.life_trash set removed=now()-interval '31 days'");
 await login(B);assert.equal((await rpc('life_bin',[space])).length,0);
 console.log('PASS: 回收站跨成员恢复、过期、备份补缺与篡改拒绝');
}finally{await db.close()}

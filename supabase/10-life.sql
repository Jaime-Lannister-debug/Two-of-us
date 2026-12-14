-- 在 01–09 和成员方案 B 之后执行；旧客户端删除同样会进入回收站。
begin;
create table if not exists private.life_trash(
 id uuid primary key default gen_random_uuid(),shared_id text not null,kind text not null,
 actor uuid not null,removed timestamptz not null default now(),payload jsonb not null,children jsonb not null);
create index if not exists life_expiry on private.life_trash(removed);
alter table private.life_trash enable row level security;
revoke all on private.life_trash from public,anon,authenticated;
create or replace function private.life_capture() returns trigger language plpgsql security definer set search_path='' as $$
declare kids jsonb:='[]';
begin
 if auth.uid() is null then return old;end if;
 if not private.can_access_space(old.shared_id) then raise exception '没有权限';end if;
 if tg_table_name='milestones' then
 select coalesce(jsonb_agg(m),'[]') into kids from public.milestone_memories m where m.milestone_id=old.id and m.shared_id=old.shared_id;
 end if;
 delete from private.life_trash where removed<=now()-interval '30 days';
 insert into private.life_trash(shared_id,kind,actor,payload,children) values(old.shared_id,tg_table_name,auth.uid(),to_jsonb(old),kids);
 return old;
end$$;
revoke all on function private.life_capture() from public,anon,authenticated;
drop trigger if exists life_capture on public.shared_items;
create trigger life_capture before delete on public.shared_items for each row execute function private.life_capture();
drop trigger if exists life_capture on public.milestones;
create trigger life_capture before delete on public.milestones for each row execute function private.life_capture();

create or replace function public.life_bin(p_space text,p_restore uuid default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare r private.life_trash%rowtype;
begin
 if auth.uid() is null or not private.can_access_space(p_space) then raise exception '请先加入共享空间';end if;
 delete from private.life_trash where removed<=now()-interval '30 days';
 if p_restore is not null then
 delete from private.life_trash where id=p_restore and shared_id=p_space returning * into r;
 if not found then raise exception '记录已恢复或已过期';end if;
 if r.kind='milestones' then
 insert into public.milestones select * from jsonb_populate_record(null::public.milestones,r.payload);
 insert into public.milestone_memories select * from jsonb_populate_recordset(null::public.milestone_memories,r.children);
 else
 insert into public.shared_items select * from jsonb_populate_record(null::public.shared_items,r.payload);
 end if;
 end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'deleted',removed,'actor',actor,'title',payload->>'title','content',payload->>'content','count',jsonb_array_length(children)) order by removed desc),'[]') from private.life_trash where shared_id=p_space);
exception when unique_violation then raise exception '已存在相同记录或在一起纪念日，请先检查。原记录仍在回收站。';
end$$;

-- 仅保留服务器生成的摘要，防止篡改备份冒充另一成员。恢复仅补缺，不覆盖。
create table if not exists private.life_hashes(hash bytea primary key,space text not null,owner_id uuid not null);
alter table private.life_hashes enable row level security;
revoke all on private.life_hashes from public,anon,authenticated;
create or replace function public.life_backup(p_space text,p_restore jsonb default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare doc jsonb; k text; n integer; total integer:=0;
begin
 if auth.uid() is null or not private.can_access_space(p_space) then raise exception '请先加入共享空间';end if;
 if p_restore is not null then
 if not exists(select 1 from private.life_hashes where hash=sha256(convert_to(p_restore::text,'UTF8')) and owner_id=auth.uid() and space=p_space)
 then raise exception '请使用此账号在当前空间导出的原始备份';end if;
 -- 使用固定表名，恢复已验证快照。已存在的记录（包括软删除）保留当前版本。
 foreach k in array array['shared_items','milestones','milestone_memories','shared_profiles','mood_entries','mood_reads','ledger_categories','item_notifications'] loop
 
 execute format('insert into public.%I select * from jsonb_populate_recordset(null::public.%I,$1) on conflict do nothing',k,k)
 using coalesce(nullif(p_restore->k,'null'),'[]');
 get diagnostics n=row_count;total:=total+n;
 end loop;
 -- 只在新插入的账目上恢复分摊、凭证，禁止把旧分摊混入已编辑记录。
 with inserted as (
 insert into public.ledger_entries select * from jsonb_populate_recordset(null::public.ledger_entries,coalesce(nullif(p_restore->'ledger_entries','null'),'[]')) on conflict do nothing returning id
 ), allocations as (
 insert into public.ledger_allocations select a.* from jsonb_populate_recordset(null::public.ledger_allocations,coalesce(nullif(p_restore->'ledger_allocations','null'),'[]')) a join inserted i on i.id=a.entry_id
 ), receipts as (
 insert into public.ledger_receipts select a.* from jsonb_populate_recordset(null::public.ledger_receipts,coalesce(nullif(p_restore->'ledger_receipts','null'),'[]')) a join inserted i on i.id=a.entry_id
 ) select total+count(*) into total from inserted;
 return jsonb_build_object('restored',total);
 end if;
 select jsonb_build_object('version',2,'shared_id',p_space,'exported_at',now(),
 'shared_items',(select jsonb_agg(x) from public.shared_items x where shared_id=p_space),
 'shared_profiles',(select jsonb_agg(x) from public.shared_profiles x where shared_id=p_space),
 'milestones',(select jsonb_agg(x) from public.milestones x where shared_id=p_space),
 'milestone_memories',(select jsonb_agg(x) from public.milestone_memories x where shared_id=p_space and deleted_at is null),
 'mood_entries',(select jsonb_agg(x) from public.mood_entries x where shared_id=p_space),
 'mood_reads',(select jsonb_agg(x) from public.mood_reads x join public.mood_entries m on x.mood_id=m.id where m.shared_id=p_space and x.user_id=auth.uid()),
 'item_notifications',(select jsonb_agg(x) from public.item_notifications x where shared_id=p_space and recipient_id=auth.uid()),
 'ledger_categories',(select jsonb_agg(x) from public.ledger_categories x where shared_id=p_space),
 'ledger_entries',(select jsonb_agg(x) from public.ledger_entries x where shared_id=p_space and deleted_at is null),
 'ledger_allocations',(select jsonb_agg(x) from public.ledger_allocations x join public.ledger_entries e on e.id=x.entry_id where e.shared_id=p_space and e.deleted_at is null),
 'ledger_receipts',(select jsonb_agg(x) from public.ledger_receipts x join public.ledger_entries e on e.id=x.entry_id where e.shared_id=p_space and e.deleted_at is null))
 into doc;
 insert into private.life_hashes values(sha256(convert_to(doc::text,'UTF8')),p_space,auth.uid()) on conflict do nothing;
 return doc;
end$$;
revoke all on function public.life_bin(text,uuid),public.life_backup(text,jsonb) from public,anon;
grant execute on function public.life_bin(text,uuid),public.life_backup(text,jsonb) to authenticated;
-- 满瓶后继续写入，按时间和 UUID 分组，保留原 id 和已读状态。
create or replace function public.add_mood(p_shared_id text,p_kind text,p_content text)
returns uuid language plpgsql security definer set search_path='' as $$
declare new_id uuid;
begin
 if auth.uid() is null or not private.can_access_space(p_shared_id) then raise exception '请先登录并加入共享空间' using errcode='42501'; end if;
 if p_kind is null or p_kind not in ('happy','sad') then raise exception '心情瓶子类型无效'; end if;
 if p_content is null or char_length(btrim(p_content)) not between 1 and 1000 then raise exception '请填写 1–1000 字的心情'; end if;
 perform pg_advisory_xact_lock(hashtextextended('mood:'||p_shared_id||':'||p_kind,0));
 insert into public.mood_entries(shared_id,kind,content,created_by) values(p_shared_id,p_kind,btrim(p_content),auth.uid()) returning id into new_id;
 return new_id;
end;$$;


revoke all on function public.add_mood(text,text,text) from public,anon;
grant execute on function public.add_mood(text,text,text) to authenticated;
commit;

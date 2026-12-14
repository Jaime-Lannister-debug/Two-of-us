-- 在 01–09 和成员方案 B 之后执行；旧客户端删除同样会进入回收站。
begin;
alter table public.shared_items add column if not exists updated_at timestamptz;
create or replace function private.life_touch() returns trigger language plpgsql set search_path='' as $$
begin new.updated_at:=now();return new;end$$;
drop trigger if exists life_touch on public.shared_items;
create trigger life_touch before insert or update on public.shared_items for each row execute function private.life_touch();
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
 insert into private.life_budget select * from jsonb_populate_recordset(null::private.life_budget,coalesce(nullif(p_restore->'budgets','null'),'[]')) on conflict do nothing;
 insert into private.life_review select * from jsonb_populate_recordset(null::private.life_review,coalesce(nullif(p_restore->'reviews','null'),'[]')) on conflict do nothing;
 insert into private.life_letters select * from jsonb_populate_recordset(null::private.life_letters,coalesce(nullif(p_restore->'opened_letters','null'),'[]')) on conflict do nothing;
 return jsonb_build_object('restored',total);
 end if;
 select jsonb_build_object('version',2,'shared_id',p_space,'exported_at',now(),
 'reviews',(select jsonb_agg(to_jsonb(x)||jsonb_build_object('stars',x.stars::text)) from private.life_review x where space=p_space),
 'budgets',(select jsonb_agg(x) from private.life_budget x where space=p_space),
 'opened_letters',(select jsonb_agg(x) from private.life_letters x where shared_id=p_space and recipient=auth.uid() and opens<=(now() at time zone 'Asia/Shanghai')::date),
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
-- 未来信：到期前无直接读权限；收件人由成员表确定，不能指定外部账号。
create table if not exists private.life_letters(
 id uuid primary key default gen_random_uuid(), shared_id text not null,
 author uuid not null, recipient uuid not null, opens date not null,
 body text not null check(char_length(btrim(body)) between 1 and 5000),
 photo text,created_at timestamptz not null default now(),
 seen uuid[] not null default '{}');
alter table private.life_letters enable row level security;
revoke all on private.life_letters from public,anon,authenticated;
create or replace function public.life_mail(p_space text,p_action text default 'list',p_id uuid default null,p_day date default null,p_body text default null,p_photo text default null,p_both boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); other uuid; today date:=(now() at time zone 'Asia/Shanghai')::date; msg jsonb;
begin
 if u is null or not private.can_access_space(p_space) then raise exception '请先加入共享空间';end if;
 if p_action='send' then
 select user_id into other from public.shared_members where shared_id=p_space and user_id<>u limit 1;
 if other is null then raise exception '请先邀请对方';end if;
 if p_day is null or p_day<=today or p_day>'2200-12-31' then raise exception '请选择明天或更晚的日期';end if;
 if p_photo is not null and p_photo !~ '^https://pub-e97c7ebcf6e7475d85a27152bc869d5f\.r2\.dev/covers/' then raise exception '附件链接无效';end if;
 insert into private.life_letters(id,shared_id,author,recipient,opens,body,photo)
 values(p_id,p_space,u,other,p_day,p_body,p_photo);
 if p_both then insert into private.life_letters(shared_id,author,recipient,opens,body,photo) values(p_space,u,u,p_day,p_body,p_photo);end if;
 return 'true'::jsonb;
 elsif p_action='read' then
 update private.life_letters set seen=case when u=any(seen) then seen else array_append(seen,u) end
 where shared_id=p_space and id=p_id and recipient=u and opens<=today
 returning jsonb_build_object('body',body,'photo',photo) into msg;
 if not found then raise exception '尚未到开启日期或你不是收件人';end if;
 return msg;
 end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('id',id,'opens',opens,'ready',opens<=today,'unread',opens<=today and not(u=any(seen)),'author',author) order by opens desc),'[]')
 from private.life_letters where shared_id=p_space and recipient=u);
end$$;
revoke all on function public.life_mail(text,text,uuid,date,text,text,boolean) from public,anon;
grant execute on function public.life_mail(text,text,uuid,date,text,text,boolean) to authenticated;

-- 月预算和结算只计算差额，不生成交易。
create table if not exists private.life_budget(space text,period date,amount bigint check(amount between 0 and 1000000000000),skip boolean default false,primary key(space,period));
alter table private.life_budget enable row level security;
revoke all on private.life_budget from public,anon,authenticated;
create or replace function public.life_month(p_space text,p_date date,p_budget bigint default null,p_skip boolean default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare d date:=date_trunc('month',p_date)::date; diff numeric;
begin
 perform private.ledger_require(p_space);
 if p_budget is not null or p_skip is not null then
 insert into private.life_budget values(p_space,d,p_budget,coalesce(p_skip,false)) on conflict(space,period) do update set amount=coalesce(p_budget,life_budget.amount),skip=coalesce(p_skip,life_budget.skip);
 end if;
 select coalesce(sum((case when e.payer_user_id=auth.uid() then e.amount_minor else 0 end-coalesce(a.amount_minor,0))*(case when e.kind='expense' then 1 else -1 end)),0) into diff
 from public.ledger_entries e left join public.ledger_allocations a on a.entry_id=e.id and a.user_id=auth.uid()
 where e.shared_id=p_space and e.deleted_at is null and e.scope='shared' and e.occurred_on>=d and e.occurred_on<d+interval '1 month';
 return jsonb_build_object('balance',diff::text,'plan',(select to_jsonb(b) from private.life_budget b where space=p_space and period=d));
end$$;
revoke all on function public.life_month(text,date,bigint,boolean) from public,anon;
grant execute on function public.life_month(text,date,bigint,boolean) to authenticated;

-- 双方独立评分，作者由数据库推断。
create table if not exists private.life_review(space text,item uuid,author uuid,stars numeric(3,1) check(stars between 0 and 10),opinion text check(length(opinion)<=1000),primary key(space,item,author));
alter table private.life_review enable row level security;
revoke all on private.life_review from public,anon,authenticated;
create or replace function public.life_rate(p_space text,p_item uuid,p_rating numeric default null,p_text text default '')
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not private.can_access_space(p_space) or not exists(select 1 from public.shared_items where id=p_item and shared_id=p_space) then raise exception '记录不存在或无权限';end if;
 if p_rating is not null then
 insert into private.life_review values(p_space,p_item,auth.uid(),p_rating,p_text)
 on conflict(space,item,author) do update set stars=p_rating,opinion=p_text;
 end if;
 return (select coalesce(jsonb_agg(r),'[]') from private.life_review r where space=p_space and item=p_item);
end$$;
revoke all on function public.life_rate(text,uuid,numeric,text) from public,anon;
grant execute on function public.life_rate(text,uuid,numeric,text) to authenticated;
alter table public.ledger_entries add column if not exists trip uuid;
alter table public.ledger_entries add column if not exists recurring boolean not null default false;
create or replace function public.life_trip(p_space text,p_trip uuid) returns text language plpgsql security definer set search_path='' as $$
begin
 perform private.ledger_require(p_space);
 return (select coalesce(sum(amount_minor),0)::text from public.ledger_entries where shared_id=p_space and trip=p_trip and kind='expense' and scope='shared' and deleted_at is null);
end$$;
revoke all on function public.life_trip(text,uuid) from public,anon;
grant execute on function public.life_trip(text,uuid) to authenticated;

create or replace function public.ledger_save(p_space text,p_id uuid,p_expected_version integer,p_request_id uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
#variable_conflict use_variable
<<entry_values>>
declare oldrow public.ledger_entries%rowtype; members uuid[]; amount bigint; who uuid; payer uuid; cat uuid; subcat uuid; day date; mode text; scope text; purpose text; kind text; shares jsonb; receipt text; result jsonb; prior private.ledger_mutations%rowtype; signature jsonb;
begin
 perform private.ledger_require(p_space);
 if p_id is null or p_request_id is null or p_expected_version is null or p_data is null then raise exception '缺少记录标识或版本';end if;
 signature:=jsonb_build_object('id',p_id,'version',p_expected_version,'data',p_data);
 perform pg_advisory_xact_lock(hashtextextended('ledger:'||auth.uid()::text||':'||p_request_id::text,0));
 select * into prior from private.ledger_mutations where user_id=auth.uid() and request_id=p_request_id;
 if found then
  if prior.shared_id<>p_space or prior.payload<>signature then raise exception '请求内容已变化，请重新保存';end if;
  return prior.result;
 end if;
 -- 与邀请加入使用同一空间锁，保证两位参与人的快照在事务内一致。
 perform pg_advisory_xact_lock(hashtextextended(p_space,0));
 select array_agg(user_id order by user_id) into members from public.shared_members where shared_id=p_space;
 if coalesce(cardinality(members),0)<>2 then raise exception '双人账本需要共享空间中有两位成员';end if;
 select * into oldrow from public.ledger_entries where id=p_id for update;
 if found then
  if oldrow.shared_id<>p_space or oldrow.created_by<>auth.uid() then raise exception '只能编辑自己创建的账目' using errcode='42501';end if;
  if oldrow.deleted_at is not null or oldrow.version<>p_expected_version then raise exception '账目已被修改或删除，请刷新后重试';end if;
 elsif p_expected_version<>0 then raise exception '账目不存在或已被删除';end if;
 if coalesce(p_data->>'amount_minor','') !~ '^[0-9]{1,13}$' then raise exception '金额必须为大于零的整数分';end if;
 amount:=(p_data->>'amount_minor')::bigint;
 if amount not between 1 and 1000000000000 then raise exception '金额须大于零且不超过 100 亿元';end if;
 purpose:=nullif(p_data->>'purpose','');
 if purpose is null then
  -- 兼容仍开着旧网页的客户端：新记录留空，编辑保留原用途。
  purpose:=oldrow.purpose;
 elsif purpose not in ('self','romance') then raise exception '消费用途必须为自己消费或恋爱消费';end if;
 kind:=p_data->>'kind';scope:=p_data->>'scope';payer:=(p_data->>'payer_user_id')::uuid;cat:=(p_data->>'category_id')::uuid;subcat:=nullif(p_data->>'subcategory_id','')::uuid;
 if kind is null or kind not in ('expense','income') or scope is null or scope not in ('shared','personal') or payer is null or not(payer=any(members)) then raise exception '收支类型、消费性质或付款/收款人无效';end if;
 if not exists(select 1 from public.ledger_categories where id=cat and shared_id=p_space and parent_id is null and ledger_categories.kind=kind) then raise exception '请选择对应收支类型的一级分类';end if;
 if subcat is not null and not exists(select 1 from public.ledger_categories where id=subcat and shared_id=p_space and parent_id=cat and ledger_categories.kind=kind) then raise exception '二级分类不属于当前一级分类';end if;
 if coalesce(p_data->>'occurred_on','') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception '请填写有效发生日期';end if;
 day:=(p_data->>'occurred_on')::date;
 if day<'1900-01-01' or day>(now() at time zone 'Asia/Shanghai')::date then raise exception '发生日期应为今天或过去日期';end if;
 if char_length(btrim(coalesce(p_data->>'description',''))) not between 1 and 120 or char_length(coalesce(p_data->>'notes',''))>2000 then raise exception '请填写 1–120 字说明，备注最多 2000 字';end if;
 if coalesce(p_data->>'payment_method','') not in ('','现金','微信','支付宝','银行卡','信用卡','其他') then raise exception '支付方式无效';end if;
 if scope='personal' then
  who:=(p_data->>'owner_user_id')::uuid;mode:='none';
  if who is null or not(who=any(members)) then raise exception '各自消费必须指定属于哪位成员';end if;
  shares:=jsonb_build_array(jsonb_build_object('user_id',who,'amount_minor',amount::text));
 else
  who:=null;mode:=p_data->>'split_method';
  if mode='equal' then
   shares:=jsonb_build_array(jsonb_build_object('user_id',members[1],'amount_minor',((amount+1)/2)::text),jsonb_build_object('user_id',members[2],'amount_minor',(amount/2)::text));
  elsif mode='custom' then
   shares:=p_data->'allocations';
   if jsonb_typeof(shares) is distinct from 'array' then raise exception '请填写两人的分摊金额';end if;
   if jsonb_array_length(shares)<>2 then raise exception '请填写两人的分摊金额';end if;
   if exists(select 1 from jsonb_array_elements(shares) s where coalesce(s->>'amount_minor','') !~ '^[0-9]{1,13}$' or not(coalesce(s->>'user_id','')=any(members::text[]))) then raise exception '分摊金额或成员无效';end if;
   if (select count(distinct s->>'user_id') from jsonb_array_elements(shares) s)<>2 or (select sum((s->>'amount_minor')::numeric) from jsonb_array_elements(shares) s)<>amount then raise exception '两人的分摊金额合计必须等于总金额';end if;
  else raise exception '请选择共同消费的分摊方式';end if;
 end if;
 receipt:=nullif(p_data->>'receipt_key','');
 if receipt is not null and (char_length(receipt)>500 or left(receipt,char_length('ledger/'||p_space||'/'||auth.uid()::text||'/'||p_id::text||'/'))<>'ledger/'||p_space||'/'||auth.uid()::text||'/'||p_id::text||'/' or receipt !~ '/[a-f0-9-]{36}\.jpg$') then raise exception '凭证不属于当前记录或创建人';end if;
 if p_data->>'trip' is not null and not exists(select 1 from public.shared_items i where i.shared_id=p_space and i.id=(p_data->>'trip')::uuid) then raise exception '关联旅行不存在';end if;
 if oldrow.id is null then
  insert into public.ledger_entries(id,shared_id,kind,amount_minor,scope,purpose,owner_user_id,payer_user_id,split_method,category_id,subcategory_id,occurred_on,description,notes,payment_method,trip,recurring)
  values(p_id,p_space,kind,amount,scope,purpose,who,payer,mode,cat,subcat,day,btrim(p_data->>'description'),coalesce(p_data->>'notes',''),coalesce(p_data->>'payment_method',''),(p_data->>'trip')::uuid,coalesce((p_data->>'recurring')::boolean,false));
 else
  update public.ledger_entries set trip=case when p_data?'trip' then (p_data->>'trip')::uuid else oldrow.trip end,recurring=coalesce((p_data->>'recurring')::boolean,oldrow.recurring),kind=entry_values.kind,amount_minor=amount,scope=entry_values.scope,purpose=entry_values.purpose,owner_user_id=who,payer_user_id=payer,split_method=mode,category_id=cat,subcategory_id=subcat,occurred_on=day,description=btrim(p_data->>'description'),notes=coalesce(p_data->>'notes',''),payment_method=coalesce(p_data->>'payment_method',''),updated_at=now(),version=version+1 where id=p_id;
 end if;
 delete from public.ledger_allocations where entry_id=p_id;
 insert into public.ledger_allocations(entry_id,user_id,amount_minor) select p_id,(s->>'user_id')::uuid,(s->>'amount_minor')::bigint from jsonb_array_elements(shares) s;
 delete from public.ledger_receipts where entry_id=p_id;
 if receipt is not null then insert into public.ledger_receipts values(p_id,receipt,auth.uid());end if;
 select jsonb_build_object('id',id,'version',version) into result from public.ledger_entries where id=p_id;
 insert into private.ledger_mutations(user_id,request_id,shared_id,payload,result) values(auth.uid(),p_request_id,p_space,signature,result);
 return result;
end$$;


notify pgrst,'reload schema';
commit;

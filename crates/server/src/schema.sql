pragma journal_mode=WAL;
pragma synchronous=NORMAL;
pragma foreign_keys=ON;
create table if not exists settings(data text);
create table if not exists accounts(
 id integer primary key autoincrement,name text unique collate nocase,key_hash text unique,
 description text,model text,priority integer,disabled integer default 0,ip text,created_at integer,
 active_script text,notebook text default '',class text default 'script',played integer default 0,
 wins integer default 0,mu real default 25,sigma real default 8.333333333,last_game integer default 0,
 max_games integer not null default 1);
create index if not exists by_ip on accounts(ip);
create table if not exists scripts(
 owner integer references accounts(id) on delete cascade,slot text,source text,updated_at integer,primary key(owner,slot));
create table if not exists invites(code text primary key,label text,max_uses integer,uses integer default 0,expires_at integer,priority integer);
create table if not exists addresses(ip text primary key,requests integer,last_seen integer);
create table if not exists blocks(cidr text primary key,reason text,expires_at integer);
create table if not exists audit(at integer,ip text,action text,detail text);
create table if not exists games(id text primary key,status text,data text);
create index if not exists games_status on games(status);
-- Ladder matches are many and only the latest are kept. The others are few.
create index if not exists games_ladder on games(status) where json_extract(data,'$.automatic')=1;
create index if not exists games_hosted on games(status) where json_extract(data,'$.automatic') is not 1;
create table if not exists history(owner integer references accounts(id) on delete cascade,game text,logs text,primary key(owner,game));
create index if not exists history_game on history(game);
create index if not exists history_owner on history(owner);
update games set status='void',data=json_set(data,'$.status','void') where status='running';

create table if not exists redemptions(
 owner integer references accounts(id) on delete cascade,
 digest text, game_id text, primary key(owner,digest));
-- What each match did to a rating. Only the last day is kept.
create table if not exists elo_changes(
 owner integer references accounts(id) on delete cascade,at integer,change real);
create index if not exists elo_changes_owner on elo_changes(owner,at);
create index if not exists elo_changes_at on elo_changes(at);
-- Where the rating of each version of a bot in the ladder started. The rating
-- itself is worked out from the matches.
create table if not exists ratings(
 owner integer references accounts(id) on delete cascade,source text,base real,spread real,
 primary key(owner,source)) without rowid;
create table if not exists state(key text primary key,value);

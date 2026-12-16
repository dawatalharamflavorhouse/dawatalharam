-- Future migration (NOT applied): proper Chart of Accounts tables.
-- Until this is applied, the app stores the COA document as JSON in
-- daily_summaries.data (kind = 'chart_of_accounts'); see src/lib/coaStore.ts.

create table if not exists public.chart_of_accounts (
  id text not null,
  "shopId" text not null,
  name text not null,
  type text not null,
  "detailType" text,
  "parentId" text,
  active boolean not null default true,
  system boolean not null default false,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now(),
  primary key ("shopId", id)
);

create table if not exists public.inventory_item_accounts (
  "shopId" text not null,
  "productId" text not null,
  "inventoryAccountId" text not null,
  "cogsAccountId" text not null,
  primary key ("shopId", "productId")
);

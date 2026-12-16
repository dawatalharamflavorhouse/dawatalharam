// COA persistence bound to the app Supabase client. Storage logic lives in
// coaStoreCore.ts (hidden config row in `products`; see that file for why
// daily_summaries cannot be used).
import { supabase } from './supabase';
import { createCoaStore } from './coaStoreCore';

export * from './coaStoreCore';

const store = createCoaStore(supabase as any);
export const loadCoa = store.loadCoa;
export const saveCoa = store.saveCoa;

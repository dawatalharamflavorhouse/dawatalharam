import { supabase } from './supabase';
import { db } from './db';
import { MENU_DISHES, dishBasePrice } from './menuData';
import { defaultDishMode, serializeRecipe } from './recipes';

/**
 * Loads the 40-dish restaurant menu into the shop's products.
 * Idempotent: dishes already present (matched by exact name) are left
 * untouched, so prices/stock edited in the Stock page are never overwritten,
 * and nothing already in the shop (old vape products included) is deleted.
 * Dishes are cooked to order, so stock starts at a high number and cost at 0
 * until real cost prices are entered.
 */
export const loadRestaurantMenu = async (shopId: string) => {
  if (!shopId) throw new Error('shopId is required for loading the menu');

  const { data: existing, error: readError } = await supabase
    .from('products')
    .select('id, name')
    .eq('shopId', shopId);
  if (readError) throw new Error(`Could not read existing products: ${readError.message}`);

  const existingNames = new Set((existing || []).map((p: any) => p.name));
  const missing = MENU_DISHES.filter(dish => !existingNames.has(dish.name));
  const timestampIso = new Date().toISOString();

  if (missing.length > 0) {
    const rows = missing.map(dish => ({
      id: crypto.randomUUID(),
      name: dish.name,
      category: dish.category,
      costPrice: 0,
      sellingPrice: dishBasePrice(dish),
      // Purchased/ready-made dishes (Naan/Roti) start with real zero stock;
      // cooked dishes keep the high placeholder (stock comes from recipes).
      stockQuantity: defaultDishMode(dish.category) === 'purchased' ? 0 : 9999,
      brand: defaultDishMode(dish.category) === 'purchased'
        ? serializeRecipe({ half: [], full: [], regular: [], mode: 'purchased', stockInitialized: true })
        : null,
      minStockLevel: 0,
      unit: dish.sizeType === 'kg' ? 'kg' : dish.sizeType === 'portion' ? 'portion' : 'piece',
      shopId,
      createdAt: timestampIso,
      updatedAt: timestampIso,
    }));
    const { error: insertError } = await supabase.from('products').insert(rows);
    if (insertError) throw new Error(`Could not load the menu: ${insertError.message}`);
    // Make the new dishes usable on this device straight away (checkout reads
    // the local copy); the normal cloud sync will confirm them.
    await db.products.bulkPut(rows as any);
  }

  return { added: missing.length, total: MENU_DISHES.length };
};

export const seedSampleData = async (shopId: string) => {
  if (!shopId) throw new Error('shopId is required for seeding data');

  const timestampIso = new Date().toISOString();

  // 1. Products: the restaurant menu
  await loadRestaurantMenu(shopId);
  const { data: menuProducts } = await supabase
    .from('products')
    .select('id, name, sellingPrice')
    .eq('shopId', shopId)
    .in('name', MENU_DISHES.map(d => d.name));
  const productRefs = (menuProducts || []).map((p: any) => ({
    id: p.id,
    name: p.name,
    sellingPrice: Number(p.sellingPrice) || 0,
  }));
  if (productRefs.length === 0) throw new Error('Menu products could not be loaded');
  const pick = (i: number) => productRefs[i % productRefs.length];

  // 2. Customers
  const customerDefs = [
    { name: 'Ahmed Khan',  phone: '03001234567', email: 'ahmed@example.com',  creditBalance: 1500 },
    { name: 'Sara Ali',    phone: '03217654321', email: 'sara@example.com',   creditBalance: 0 },
    { name: 'Zainab Bibi', phone: '03339876543', email: 'zainab@example.com', creditBalance: 500 },
  ];
  const customerRefs: Array<{ id: string } & (typeof customerDefs)[number]> = [];
  for (const c of customerDefs) {
    const id = crypto.randomUUID();
    await supabase.from('customers').insert({ id, ...c, shopId, createdAt: timestampIso });
    customerRefs.push({ id, ...c });
  }

  // 3. Expenses
  const expenseDefs = [
    { description: 'Shop Rent - March', amount: 45000, category: 'Rent',      expenseDate: timestampIso },
    { description: 'Electricity Bill',  amount: 12500, category: 'Utilities', expenseDate: timestampIso },
    { description: 'Staff Salary - Ali', amount: 25000, category: 'Salary',   expenseDate: timestampIso },
  ];
  for (const e of expenseDefs) {
    const id = crypto.randomUUID();
    await supabase.from('expenses').insert({ id, ...e, shopId, createdAt: timestampIso });
  }

  // 4. Sales
  const saleDefs = [
    {
      customerId: customerRefs[0].id,
      totalAmount: pick(0).sellingPrice,
      paymentMethod: 'cash',
      items: [{ productId: pick(0).id, productName: pick(0).name, quantity: 1, unitPrice: pick(0).sellingPrice, totalPrice: pick(0).sellingPrice, saleType: 'regular' }],
    },
    {
      customerId: customerRefs[1].id,
      totalAmount: pick(1).sellingPrice * 2 + pick(2).sellingPrice,
      paymentMethod: 'online',
      items: [
        { productId: pick(1).id, productName: pick(1).name, quantity: 2, unitPrice: pick(1).sellingPrice, totalPrice: pick(1).sellingPrice * 2, saleType: 'regular' },
        { productId: pick(2).id, productName: pick(2).name, quantity: 1, unitPrice: pick(2).sellingPrice, totalPrice: pick(2).sellingPrice, saleType: 'regular' },
      ],
    },
    {
      customerId: customerRefs[2].id,
      totalAmount: pick(3).sellingPrice,
      paymentMethod: 'credit',
      items: [{ productId: pick(3).id, productName: pick(3).name, quantity: 1, unitPrice: pick(3).sellingPrice, totalPrice: pick(3).sellingPrice, saleType: 'regular' }],
    },
  ];
  for (const s of saleDefs) {
    const id = crypto.randomUUID();
    await supabase.from('sales').insert({ id, ...s, shopId, saleDate: timestampIso, createdAt: timestampIso });
  }

  // 5. Credits
  const creditId = crypto.randomUUID();
  await supabase.from('credits').insert({
    id: creditId,
    creditType: 'customer',
    customerId: customerRefs[0].id,
    entityName: customerRefs[0].name,
    amount: 1500,
    description: 'Opening credit balance',
    transactionType: 'given',
    shopId,
    createdAt: timestampIso,
  });

  // 6. Shop Settings
  await supabase.from('settings').upsert({
    id: shopId,
    shopName: 'Dawat Al-Haram \u2013 Flavour House',
    shopLogo: '/icon.svg',
    shopAddress: 'Street 10, Al-Meher Colony, E-11/4, Islamabad',
    shopPhone: '0320 7001737',
    shopEmail: '',
    currency: 'PKR',
    taxRate: 0,
    footerMessage: 'Thank you for dining with us!',
    showShopAddress: true,
    showShopPhone: true,
    showCustomerDetails: true,
    showPaymentMethod: true,
    updatedAt: timestampIso,
  });

  return true;
};

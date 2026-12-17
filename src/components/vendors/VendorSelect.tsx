import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useAuth } from '../../contexts/AuthContext';
import type { Vendor } from '../../lib/vendors';
import { ensureVendor, loadVendors } from '../../lib/vendorService';

// Vendor/payee picker: select from vendor master + inline "+ New vendor".
// Value stays the vendor NAME (existing transaction storage), so old
// free-text names keep working and are adopted into the master.
const VendorSelect: React.FC<{
  value: string;
  onChange: (name: string) => void;
  placeholder?: string;
  className?: string;
}> = ({ value, onChange, placeholder, className }) => {
  const { shopId } = useAuth();
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');

  useEffect(() => {
    if (!shopId) return;
    loadVendors(shopId).then(setVendors).catch(() => setVendors([]));
  }, [shopId]);

  const names = [...new Set([
    ...(value ? [value] : []),
    ...vendors.filter(v => v.active || v.name === value).map(v => v.name),
  ])].sort((a, b) => a.localeCompare(b));

  const createVendor = async () => {
    const name = newName.trim();
    if (!name || !shopId) return;
    try {
      setVendors(await ensureVendor(shopId, name));
      onChange(name);
      setAdding(false);
      setNewName('');
      toast.success(`Vendor "${name}" added.`);
    } catch (e: any) {
      toast.error(e?.message || 'Vendor could not be added.');
    }
  };

  if (adding) {
    return (
      <div className="flex gap-2">
        <input className={className} value={newName} autoFocus
          placeholder="New vendor name"
          onChange={e => setNewName(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void createVendor(); } }} />
        <button type="button" onClick={createVendor}
          className="px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-lg text-sm shrink-0">
          Add
        </button>
        <button type="button" onClick={() => setAdding(false)}
          className="px-3 py-2.5 bg-white border border-slate-300 text-slate-600 font-bold rounded-lg text-sm shrink-0">
          Cancel
        </button>
      </div>
    );
  }

  return (
    <select className={className} value={value}
      onChange={e => {
        if (e.target.value === '__new_vendor__') { setAdding(true); return; }
        onChange(e.target.value);
      }}>
      <option value="">{placeholder || 'Select vendor…'}</option>
      {names.map(name => <option key={name} value={name}>{name}</option>)}
      <option value="__new_vendor__">+ New vendor</option>
    </select>
  );
};

export default VendorSelect;

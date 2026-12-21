/* ============================================
   RAXOL Shop — منطق السلة الكامل
   ============================================ */
const CART_KEY = 'raxol_cart';

// قراءة السلة من localStorage
function getCart() {
  try {
    return JSON.parse(localStorage.getItem(CART_KEY)) || [];
  } catch { return []; }
}

// حفظ السلة
function saveCart(cart) {
  localStorage.setItem(CART_KEY, JSON.stringify(cart));
  updateCartUI();
}

// إضافة منتج
function addToCart(id, name, price, image) {
  const cart = getCart();
  const existing = cart.find(i => i.id === id);
  if (existing) {
    existing.qty += 1;
  } else {
    cart.push({ id, name, price: Number(price), image: image || '', qty: 1 });
  }
  saveCart(cart);
  showToast(`✅ تمت إضافة "${name}" إلى السلة`);
}

// إزالة منتج
function removeFromCart(id) {
  let cart = getCart().filter(i => i.id !== id);
  saveCart(cart);
}

// تعديل الكمية
function changeQty(id, delta) {
  const cart = getCart();
  const item = cart.find(i => i.id === id);
  if (!item) return;
  item.qty += delta;
  if (item.qty <= 0) {
    removeFromCart(id);
  } else {
    saveCart(cart);
  }
}

// حساب المجموع
function getCartTotal() {
  return getCart().reduce((sum, i) => sum + i.price * i.qty, 0);
}

// حساب عدد العناصر
function getCartCount() {
  return getCart().reduce((sum, i) => sum + i.qty, 0);
}

// تحديث واجهة السلة (العداد + المجموع + القائمة)
function updateCartUI() {
  const countEl = document.getElementById('cart-count');
  const totalEl = document.getElementById('cart-total');
  if (countEl) countEl.textContent = getCartCount();
  if (totalEl) totalEl.textContent = getCartTotal().toLocaleString('ar-DZ') + ' دج';
  renderCartDrawer();
}

// رسم محتوى Drawer السلة
function renderCartDrawer() {
  const list = document.getElementById('cart-items');
  const totalBox = document.getElementById('cart-drawer-total');
  const emptyMsg = document.getElementById('cart-empty');
  if (!list) return;

  const cart = getCart();
  if (!cart.length) {
    list.innerHTML = '';
    if (emptyMsg) emptyMsg.style.display = 'block';
    if (totalBox) totalBox.textContent = '0 دج';
    return;
  }
  if (emptyMsg) emptyMsg.style.display = 'none';

  list.innerHTML = cart.map(i => `
    <div class="cart-item">
      <img src="${i.image || 'https://via.placeholder.com/60'}" alt="${i.name}">
      <div class="cart-item-info">
        <h4>${i.name}</h4>
        <div class="cart-item-price">${(i.price * i.qty).toLocaleString('ar-DZ')} دج</div>
        <div class="cart-item-qty">
          <button onclick="changeQty(${i.id}, 1)">+</button>
          <span>${i.qty}</span>
          <button onclick="changeQty(${i.id}, -1)">−</button>
        </div>
      </div>
      <button class="cart-item-remove" onclick="removeFromCart(${i.id})">×</button>
    </div>
  `).join('');

  if (totalBox) totalBox.textContent = getCartTotal().toLocaleString('ar-DZ') + ' دج';
}

// فتح/إغلاق السلة
function toggleCartDrawer() {
  const drawer = document.getElementById('cart-drawer');
  const overlay = document.getElementById('cart-overlay');
  if (!drawer) return;
  drawer.classList.toggle('open');
  overlay.classList.toggle('open');
}

// إشعار منبثق
function showToast(msg) {
  let toast = document.getElementById('raxol-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'raxol-toast';
    toast.style.cssText = `
      position:fixed;bottom:100px;left:50%;transform:translateX(-50%);
      background:#0a2540;color:#fff;padding:12px 24px;border-radius:8px;
      font-weight:600;font-size:14px;z-index:9999;opacity:0;
      transition:opacity .3s;box-shadow:0 4px 15px rgba(0,0,0,.3);
    `;
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.style.opacity = '1';
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.style.opacity = '0', 2200);
}

// الانتقال لصفحة الدفع
function goToCheckout() {
  let slug = window.STORE_SLUG;

  if (!slug) {
    const pathParts = window.location.pathname.split('/').filter(Boolean);
    if (pathParts[0] === 'store' && pathParts[1]) {
      slug = pathParts[1];
    } else {
      slug = new URLSearchParams(location.search).get('store') || 'nour-shop';
    }
  }

  window.location.href = `/checkout.html?store=${slug}`;
}

// تهيئة عند التحميل
document.addEventListener('DOMContentLoaded', updateCartUI);
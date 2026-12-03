/**
 * Main POS Application Controller
 * Handles authentication, catalog rendering, vehicle type pricing,
 * customer lookup, cart calculations, checkout, receipt printing,
 * live job queue, daily close report, and offline idempotent sync engine.
 */
class PosApp {
    static escapeHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    static stripHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str).replace(/<\/?[^>]+(>|$)/g, '').trim();
    }

    static formatCustomerName(name) {
        if (!name) return I18nManager.t('walkInGuest') || 'Walk-in Guest';
        const clean = this.stripHtml(name);
        return this.escapeHtml(clean || 'Walk-in Guest');
    }

    static getCustomerInitials(name) {
        if (!name) return '?';
        const clean = this.stripHtml(name);
        if (!clean) return '?';
        const parts = clean.split(/\s+/).filter(Boolean);
        if (parts.length === 1) {
            return Array.from(parts[0]).slice(0, 2).join('').toUpperCase();
        }
        const first = Array.from(parts[0])[0] || '';
        const last = Array.from(parts[parts.length - 1])[0] || '';
        return (first + last).toUpperCase();
    }

    static generateIdempotencyKey() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            try {
                return crypto.randomUUID();
            } catch (e) {
                // fallback to timestamp + random
            }
        }
        return `pos_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    }

    static highlightMatch(text, query) {
        if (!text) return '';
        const plainText = this.stripHtml(String(text));
        const q = (query || '').trim();
        if (!q) return this.escapeHtml(plainText);

        const escapedQ = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`(${escapedQ})`, 'gi');
        const parts = plainText.split(regex);
        return parts.map(part => {
            if (part.toLowerCase() === q.toLowerCase()) {
                return `<mark class="search-match-hl">${this.escapeHtml(part)}</mark>`;
            }
            return this.escapeHtml(part);
        }).join('');
    }

    static custSearchHighlightedIndex = -1;

    static updateCustSearchHighlight(rows) {
        if (!rows || !rows.length) return;
        rows.forEach((row, idx) => {
            if (idx === this.custSearchHighlightedIndex) {
                row.classList.add('selected');
                row.scrollIntoView({ block: 'nearest' });
            } else {
                row.classList.remove('selected');
            }
        });
    }

    static currentView = 'pos';
    static ordersPage = 1;
    static ordersPageSize = 25;

    static wasFullscreenPreferred = false;

    static isFullscreen() {
        const doc = window.document;
        return !!(doc.fullscreenElement || doc.webkitFullscreenElement || doc.mozFullScreenElement || doc.msFullscreenElement);
    }

    static async enterFullscreen() {
        const doc = window.document;
        const docEl = doc.documentElement;
        if (this.isFullscreen()) {
            this.updateFullscreenIcons();
            return true;
        }

        const requestFs = docEl.requestFullscreen || docEl.webkitRequestFullscreen || docEl.mozRequestFullScreen || docEl.msRequestFullscreen;
        if (requestFs) {
            try {
                const res = requestFs.call(docEl);
                if (res && typeof res.catch === 'function') {
                    await res;
                }
                this.updateFullscreenIcons();
                return true;
            } catch (err) {
                console.warn('Enter fullscreen prevented:', err);
                return false;
            }
        }
        return false;
    }

    static async exitFullscreen() {
        const doc = window.document;
        if (!this.isFullscreen()) {
            this.updateFullscreenIcons();
            return true;
        }

        const exitFs = doc.exitFullscreen || doc.webkitExitFullscreen || doc.mozCancelFullScreen || doc.msExitFullscreen;
        if (exitFs) {
            try {
                const res = exitFs.call(doc);
                if (res && typeof res.catch === 'function') {
                    await res;
                }
                this.updateFullscreenIcons();
                return true;
            } catch (err) {
                console.warn('Exit fullscreen prevented:', err);
                return false;
            }
        }
        return false;
    }

    static async toggleFullscreen() {
        if (this.isFullscreen()) {
            this.wasFullscreenPreferred = false;
            await this.exitFullscreen();
        } else {
            this.wasFullscreenPreferred = true;
            await this.enterFullscreen();
        }
    }

    static setupPrintFullscreenPersistence() {
        // Track fullscreen state before printing starts
        window.addEventListener('beforeprint', () => {
            if (this.isFullscreen()) {
                this.wasFullscreenPreferred = true;
            }
        });

        // Auto-restore fullscreen when printing concludes
        const attemptRestore = async () => {
            if (!this.wasFullscreenPreferred) return;

            // Attempt immediate restoration
            const success = await this.enterFullscreen();
            if (!success) {
                // If browser enforces transient user activation after system print dialog,
                // arm a one-time gesture capture so the very next click, tap, or key immediately re-enters fullscreen
                const onUserGesture = async () => {
                    if (this.wasFullscreenPreferred && !this.isFullscreen()) {
                        await this.enterFullscreen();
                    }
                    window.removeEventListener('pointerdown', onUserGesture, true);
                    window.removeEventListener('keydown', onUserGesture, true);
                    window.removeEventListener('click', onUserGesture, true);
                };
                window.addEventListener('pointerdown', onUserGesture, true);
                window.addEventListener('keydown', onUserGesture, true);
                window.addEventListener('click', onUserGesture, true);
            }
        };

        window.addEventListener('afterprint', () => {
            setTimeout(attemptRestore, 150);
        });
    }

    static updateFullscreenIcons() {
        const isFs = this.isFullscreen();

        const btnFs = document.getElementById('btnToggleFullscreen');
        if (btnFs) {
            const icon = btnFs.querySelector('i');
            if (icon) {
                icon.className = isFs ? 'fa-solid fa-compress' : 'fa-solid fa-expand';
            }
            btnFs.title = isFs ? (I18nManager.t('exitFullscreen') || 'Exit Fullscreen') : (I18nManager.t('toggleFullscreen') || 'Fullscreen');
        }

        const menuFsIcon = document.getElementById('menuFullscreenIcon');
        if (menuFsIcon) {
            menuFsIcon.className = isFs ? 'fa-solid fa-compress' : 'fa-solid fa-expand';
        }
        const menuFsText = document.getElementById('menuFullscreenText');
        if (menuFsText) {
            menuFsText.textContent = isFs ? (I18nManager.t('exitFullscreen') || 'Exit Fullscreen') : (I18nManager.t('toggleFullscreen') || 'Fullscreen');
        }
    }

    static showToastNotice(msg, type = 'info') {
        const alertBox = document.getElementById('posNoticeAlert');
        const alertContent = document.getElementById('posNoticeAlertContent');
        if (alertBox && alertContent) {
            alertContent.innerHTML = this.escapeHtml(msg);
            alertBox.className = `alert alert-${type}`;
            alertBox.style.display = 'flex';
            clearTimeout(this._noticeTimer);
            this._noticeTimer = setTimeout(() => {
                alertBox.style.display = 'none';
            }, 4000);
        }
    }

    static currentDailyReportData = null;
    static isDayClosed = false;
    static isLongWaitBannerDismissed = false;
    static unfinishedOrdersCount = 0;
    static closeOrdersPage = 1;
    static closeOrdersPageSize = 15;
    static currentQueueOrdersMap = {};
    static currentCustomerSearchResults = [];
    static oilAutoRefreshTimer = null;

    static currentUser = null;
    static isOnline = true;
    static isDeviceAuthorized = true;
    static lastDeviceErrorCode = null;
    static pingInterval = null;
    static syncInterval = null;
    static currentPin = '';
    static lockTimerInterval = null;
    static lockSecondsRemaining = 0;
    static idleTimerInterval = null;
    static lastActivityTime = Date.now();

    // FontAwesome Icon Resolution & Verification
    static validFaIcons = null;

    static initIconLibrary() {
        if (this.validFaIcons) return;
        this.validFaIcons = new Set();
        try {
            for (let i = 0; i < document.styleSheets.length; i++) {
                const sheet = document.styleSheets[i];
                try {
                    const rules = sheet.cssRules || sheet.rules;
                    if (!rules) continue;
                    for (let j = 0; j < rules.length; j++) {
                        const sel = rules[j].selectorText;
                        if (sel && sel.includes(':before')) {
                            const m = sel.match(/\.(fa-[a-z0-9-]+):before/);
                            if (m) this.validFaIcons.add(m[1]);
                        }
                    }
                } catch (e) { }
            }
        } catch (e) { }

        // Guarantee core standard icons
        [
            'fa-shower', 'fa-broom', 'fa-soap', 'fa-gears', 'fa-shield-halved',
            'fa-circle-dot', 'fa-arrows-rotate', 'fa-compact-disc', 'fa-magnifying-glass-chart',
            'fa-car-battery', 'fa-lightbulb', 'fa-wind', 'fa-hands-wash', 'fa-hands-bubbles',
            'fa-spray-can', 'fa-wrench', 'fa-oil-can', 'fa-filter', 'fa-box', 'fa-bottle-droplet',
            'fa-hourglass-half', 'fa-hourglass', 'fa-play', 'fa-circle-check', 'fa-ban',
            'fa-car', 'fa-car-side', 'fa-motorcycle', 'fa-truck-pickup', 'fa-van-shuttle', 'fa-truck',
            'fa-users', 'fa-user', 'fa-user-gear', 'fa-network-wired', 'fa-server', 'fa-print'
        ].forEach(ic => this.validFaIcons.add(ic));
    }

    static isFaIconValid(iconName) {
        if (!iconName || typeof iconName !== 'string') return false;
        this.initIconLibrary();
        let clean = iconName.trim();
        const parts = clean.split(/\s+/);
        for (const p of parts) {
            if (p.startsWith('fa-') && !['fa-solid', 'fa-regular', 'fa-brands', 'fa-sharp', 'fa-spin', 'fa-2x', 'fa-lg', 'fa-sm'].includes(p)) {
                clean = p;
                break;
            }
        }
        if (!clean.startsWith('fa-')) {
            clean = 'fa-' + clean;
        }
        return this.validFaIcons.has(clean) ? clean : false;
    }

    static getValidServiceIcon(icon, category, nameEn) {
        const nameLower = (nameEn || '').toLowerCase();

        // Full Wash check: guarantees Full Wash service always displays fa-soap icon
        if (nameLower.includes('full wash') || (nameLower.includes('exterior') && nameLower.includes('interior'))) {
            return 'fa-soap';
        }

        const valid = this.isFaIconValid(icon);
        if (valid) return valid;

        // Safe fallback based on category or service name
        const cat = (category || '').toLowerCase();
        if (cat === 'repair') {
            if (nameLower.includes('tire') || nameLower.includes('puncture')) return 'fa-circle-dot';
            if (nameLower.includes('wheel') || nameLower.includes('balance')) return 'fa-arrows-rotate';
            if (nameLower.includes('brake pad')) return 'fa-compact-disc';
            if (nameLower.includes('brake') || nameLower.includes('inspect')) return 'fa-magnifying-glass-chart';
            if (nameLower.includes('battery')) return 'fa-car-battery';
            if (nameLower.includes('bulb') || nameLower.includes('light')) return 'fa-lightbulb';
            if (nameLower.includes('wiper')) return 'fa-wind';
            return 'fa-wrench';
        }

        if (cat === 'wash' || cat === 'detailing') {
            if (nameLower.includes('interior')) return 'fa-broom';
            if (nameLower.includes('engine')) return 'fa-gears';
            if (nameLower.includes('wax') || nameLower.includes('polish')) return 'fa-shield-halved';
            return 'fa-shower';
        }

        if (cat === 'maintenance') return 'fa-oil-can';

        return 'fa-shower';
    }

    static getValidProductIcon(icon, category, nameEn) {
        const valid = this.isFaIconValid(icon);
        if (valid) return valid;

        const cat = (category || '').toLowerCase();
        const nameLower = (nameEn || '').toLowerCase();

        if (cat === 'engine_oil' || nameLower.includes('oil') || nameLower.includes('synthetic')) return 'fa-oil-can';
        if (cat === 'oil_filter' || nameLower.includes('filter')) return 'fa-filter';
        if (cat === 'fluid' || nameLower.includes('coolant') || nameLower.includes('fluid')) return 'fa-bottle-droplet';
        if (cat === 'care_product' || nameLower.includes('freshener') || nameLower.includes('scent') || nameLower.includes('wax')) return 'fa-spray-can';
        if (cat === 'spare_part') return 'fa-wrench';

        return 'fa-box';
    }

    /**
     * WP3: Distinguish mechanical/repair service from wash service
     */
    static isMechanicalService(svc) {
        if (!svc) return false;
        const cat = String(svc.category || '').toLowerCase();
        const name = String(svc.name_en || svc.name || '').toLowerCase();
        const code = String(svc.code || '').toLowerCase();
        return cat === 'oil' || cat === 'oil_change' || cat === 'repair' || cat === 'maintenance' || cat === 'technical'
            || name.includes('oil change') || name.includes('engine oil') || name.includes('repair') || name.includes('maintenance') || name.includes('inspection')
            || code.includes('oil') || code.includes('repair');
    }

    /**
     * WP3: Friendly non-intrusive toast feedback
     */
    static showCartToast(msg) {
        let toast = document.getElementById('posCartToast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'posCartToast';
            toast.className = 'pos-cart-toast';
            document.body.appendChild(toast);
        }
        toast.innerHTML = `<i class="fa-solid fa-circle-info text-cyan"></i> <span>${this.escapeHtml(msg)}</span>`;
        toast.style.display = 'flex';
        toast.style.opacity = '1';
        clearTimeout(this._toastTimer);
        this._toastTimer = setTimeout(() => {
            if (toast) {
                toast.style.opacity = '0';
                setTimeout(() => { if (toast) toast.style.display = 'none'; }, 300);
            }
        }, 2200);
    }

    /**
     * WP3: Inline payment modal error feedback (replaces alert popups)
     */
    static showPaymentModalError(msg) {
        const alertEl = document.getElementById('payModalAlert');
        const alertText = document.getElementById('payModalAlertText');
        if (alertEl && alertText) {
            alertText.textContent = msg;
            alertEl.style.display = 'flex';
        } else {
            alert(msg);
        }
    }

    // POS State
    static selectedVehicleType = 'small_car'; // motorbike, small_car, suv_pickup, van_truck
    static selectedCategory = 'all';
    static currentCustomer = null; // { id, name, phone, plate, vehicle_type }
    static cart = []; // [ { id, type, name_en, name_km, price_usd, price_khr, qty, product_id, service_id } ]
    static visitAddContext = null;
    static _pendingInstallServicePrompts = new Set();
    static currentDiscount = { type: 'none', value: 0 }; // type: 'none'|'percent'|'fixed', value: number
    static pointsApplied = false;
    static pointsToRedeem = 0;
    static pointsDiscountUsd = 0.00;
    static paymentMethod = 'cash';
    static lastCompletedOrder = null;

    // Member, Upsell & Loyalty Reward States
    static currentCustomerBenefits = [];
    static activeLoyaltyReward = null;
    static loyaltyRewardGiven = null;
    static loyaltyRewardActionChosen = false;
    static activeUpsellOffer = null;
    static _currentUpsellModalOpen = false;
    static _dismissedUpsellIds = new Set();
    static _upsellCheckTimeout = null;

    // Virtual Touch Keyboard State
    static isVirtualKeyboardOpen = false;
    static virtualKeyboardLang = 'en'; // 'en', 'km', '123'
    static virtualKeyboardShift = false;
    static virtualKeyboardPos = null; // { top, left }

    // ========================================================
    // BACK OFFICE SETTINGS & BRANDING INTEGRATION
    // ========================================================
    static getSettings() {
        const catalog = PosStorage.getCatalog();
        const stored = PosStorage.getSettings();
        return {
            shop_name_en: 'Car Wash & Detailing',
            shop_name_km: 'សេវាកម្មលាងរថយន្ត និងម៉ូតូទំនើប',
            shop_address: 'St. 271, Sangkat Boeung Tumpun, Khan Mean Chey, Phnom Penh',
            shop_phone: '012 334 556 / 098 776 543',
            shop_logo: '',
            receipt_footer: 'Thank you for your visit! / សូមអរគុណ!',
            receipt_show_logo: true,
            receipt_language: 'both',
            exchange_rate: 4100,
            aba_account_name: '',
            aba_account_num: '',
            khqr_image: '',
            default_oil_mileage: 10000,
            default_oil_months: 3,
            ...(catalog?.settings || {}),
            ...(catalog?.shop || {}),
            ...(stored || {})
        };
    }

    static getExchangeRate() {
        const settings = this.getSettings();
        if (settings.exchange_rate) {
            const parsed = parseInt(settings.exchange_rate);
            if (!isNaN(parsed) && parsed > 0) return parsed;
        }
        const config = PosConfig.get();
        return parseInt(config.exchangeRate) || 4100;
    }

    static resolveAssetUrl(urlOrPath) {
        if (!urlOrPath) return null;
        const str = String(urlOrPath).trim();
        if (!str) return null;
        if (str.startsWith('data:') || str.startsWith('blob:')) return str;

        const config = PosConfig.get();
        const base = (config.backofficeUrl || PosConfig.getDefaultBackofficeUrl() || '').replace(/\/+$/, '');

        // If it's a relative path (e.g. public/uploads/...), attach configured backofficeUrl
        if (!str.startsWith('http://') && !str.startsWith('https://')) {
            return `${base}/${str.replace(/^\/+/, '')}`;
        }

        // If it's an absolute URL, check if it points to a backoffice uploads path
        // (e.g. generated as /public/uploads/...)
        // When POS is run on a phone/tablet or cloud, re-anchor to the user-configured backofficeUrl:
        const uploadsIdx = str.indexOf('/public/uploads/');
        if (uploadsIdx !== -1) {
            const relPath = str.substring(uploadsIdx + 1); // "public/uploads/..."
            return `${base}/${relPath}`;
        }

        return str;
    }

    static async cacheImageAsDataUri(url) {
        if (!url) return null;
        try {
            const res = await fetch(url);
            if (!res.ok) return null;
            const blob = await res.blob();
            return new Promise((resolve) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result);
                reader.onerror = () => resolve(null);
                reader.readAsDataURL(blob);
            });
        } catch (e) {
            return null;
        }
    }

    static async cacheSettingsAssets(settings) {
        try {
            const logoPath = settings.shop_logo_url || settings.logo_url || settings.shop_logo || settings.logo;
            const logoUrl = this.resolveAssetUrl(logoPath);
            if (logoUrl) {
                const logoData = await this.cacheImageAsDataUri(logoUrl);
                if (logoData) PosStorage.setLogoDataUri(logoData);
            }
            const khqrPath = settings.khqr_url || settings.khqr_image;
            const khqrUrl = this.resolveAssetUrl(khqrPath);
            if (khqrUrl) {
                const khqrData = await this.cacheImageAsDataUri(khqrUrl);
                if (khqrData) PosStorage.setKhqrDataUri(khqrData);
            }
        } catch (e) {
            console.warn('Could not cache settings assets offline:', e);
        }
    }

    static applyShopBranding() {
        const settings = this.getSettings();
        const lang = PosStorage.getLanguage();

        // 1. Logo
        const logoPath = settings.shop_logo_url || settings.logo_url || settings.shop_logo || settings.logo;
        const logoSrc = PosStorage.getLogoDataUri() || this.resolveAssetUrl(logoPath);
        const brandLogoImg = document.getElementById('brandLogoImg');
        const brandDefaultIcon = document.getElementById('brandDefaultIcon');
        const loginLogoImg = document.getElementById('loginLogoImg');
        const loginDefaultIcon = document.getElementById('loginDefaultIcon');

        if (logoSrc) {
            if (brandLogoImg) {
                brandLogoImg.src = logoSrc;
                brandLogoImg.style.display = 'block';
            }
            if (brandDefaultIcon) brandDefaultIcon.style.display = 'none';

            const brandIconWrap = document.querySelector('.brand-logo-icon');
            if (brandIconWrap) {
                brandIconWrap.classList.add('has-custom-logo');
                brandIconWrap.style.background = 'transparent';
                brandIconWrap.style.boxShadow = 'none';
            }

            if (loginLogoImg) {
                loginLogoImg.src = logoSrc;
                loginLogoImg.style.display = 'block';
            }
            if (loginDefaultIcon) loginDefaultIcon.style.display = 'none';

            const loginBadge = document.getElementById('loginLogoBadge');
            if (loginBadge) {
                loginBadge.style.background = 'transparent';
                loginBadge.style.boxShadow = 'none';
            }
        } else {
            // If no logo, keep what is shown today
            if (brandLogoImg) brandLogoImg.style.display = 'none';
            if (brandDefaultIcon) brandDefaultIcon.style.display = 'inline-block';

            const brandIconWrap = document.querySelector('.brand-logo-icon');
            if (brandIconWrap) {
                brandIconWrap.classList.remove('has-custom-logo');
                brandIconWrap.style.background = '';
                brandIconWrap.style.boxShadow = '';
            }

            if (loginLogoImg) loginLogoImg.style.display = 'none';
            if (loginDefaultIcon) loginDefaultIcon.style.display = 'inline-block';

            const loginBadge = document.getElementById('loginLogoBadge');
            if (loginBadge) {
                loginBadge.style.background = '';
                loginBadge.style.boxShadow = '';
            }
        }

        // 2. Shop Name (Show only active language, no secondary dual lines)
        const nameKm = settings.shop_name_km || '';
        const nameEn = settings.shop_name_en || '';
        const brandPrimary = document.getElementById('brandShopNamePrimary');
        const brandSecondary = document.getElementById('brandShopNameSecondary');

        if (lang === 'en') {
            if (brandPrimary) brandPrimary.innerHTML = '<span class="gotpos-brand-orange">G</span>OTPOS <span class="gotpos-brand-sub">Car Wash</span>';
            if (brandSecondary) {
                brandSecondary.textContent = '';
                brandSecondary.style.display = 'none';
            }
        } else {
            if (brandPrimary) brandPrimary.innerHTML = '<span class="gotpos-brand-orange">G</span>OTPOS <span class="gotpos-brand-sub">Car Wash</span>';
            if (brandSecondary) {
                brandSecondary.textContent = '';
                brandSecondary.style.display = 'none';
            }
        }

        // Login screen shop title
        const loginShopWrap = document.getElementById('loginShopNameWrap');
        const loginShopName = document.getElementById('loginShopName');
        if (loginShopWrap && loginShopName) {
            const displayName = (lang === 'en') ? (nameEn || nameKm) : (nameKm || nameEn);
            if (displayName) {
                loginShopName.textContent = displayName;
                loginShopWrap.style.display = 'block';
            } else {
                loginShopWrap.style.display = 'none';
            }
        }

        // Read-only settings exchange rate
        const cfgRate = document.getElementById('cfgExchangeRate');
        if (cfgRate) cfgRate.value = this.getExchangeRate();
    }

    static currentLayout = 'right';

    static applyLayoutPreference(layout = null) {
        const staffId = this.currentUser?.id || this.currentUser?.username;
        const pref = layout || PosStorage.getLayoutPreference(staffId) || 'right';
        this.currentLayout = (pref === 'left') ? 'left' : 'right';

        const workspace = document.querySelector('.pos-workspace');
        if (workspace) {
            if (this.currentLayout === 'left') {
                workspace.classList.add('layout-cart-left');
                workspace.classList.remove('layout-cart-right');
            } else {
                workspace.classList.add('layout-cart-right');
                workspace.classList.remove('layout-cart-left');
            }
        }

        this.updateLayoutSettingsUI(this.currentLayout);
    }

    static setLayoutPreference(layout) {
        const valid = (layout === 'left') ? 'left' : 'right';
        const staffId = this.currentUser?.id || this.currentUser?.username;
        PosStorage.setLayoutPreference(valid, staffId);
        this.applyLayoutPreference(valid);
    }

    static updateLayoutSettingsUI(activeLayout = null) {
        const pref = activeLayout || this.currentLayout || 'right';
        const cardRight = document.getElementById('layoutCardRight');
        const cardLeft = document.getElementById('layoutCardLeft');
        if (cardRight) cardRight.classList.toggle('active', pref === 'right');
        if (cardLeft) cardLeft.classList.toggle('active', pref === 'left');

        const userHint = document.getElementById('layoutUserHint');
        if (userHint) {
            const staffName = this.currentUser?.full_name || this.currentUser?.username || 'Cashier';
            const lang = PosStorage.getLanguage() || 'km';
            if (lang === 'km') {
                userHint.textContent = `រក្សាទុកសម្រាប់៖ ${staffName} (នៅលើឧបករណ៍នេះ)`;
            } else {
                userHint.textContent = `Saved for: ${staffName} (on this terminal)`;
            }
        }
    }

    static applyTheme(theme = null) {
        const activeTheme = theme || PosStorage.getTheme() || 'light';
        const menuIcon = document.getElementById('menuThemeIcon');
        const menuText = document.getElementById('menuThemeText');
        if (activeTheme === 'dark') {
            document.documentElement.setAttribute('data-theme', 'dark');
            const icon = document.getElementById('topThemeIcon');
            if (icon) icon.className = 'fa-solid fa-sun';
            if (menuIcon) menuIcon.className = 'fa-solid fa-sun';
            if (menuText) {
                menuText.setAttribute('data-i18n', 'lightMode');
                if (typeof I18nManager !== 'undefined') {
                    menuText.textContent = I18nManager.t('lightMode') || 'Light Mode';
                }
            }
            const cfg = document.getElementById('cfgDarkTheme');
            if (cfg) cfg.checked = true;
        } else {
            document.documentElement.setAttribute('data-theme', 'light');
            const icon = document.getElementById('topThemeIcon');
            if (icon) icon.className = 'fa-solid fa-moon';
            if (menuIcon) menuIcon.className = 'fa-solid fa-moon';
            if (menuText) {
                menuText.setAttribute('data-i18n', 'darkMode');
                if (typeof I18nManager !== 'undefined') {
                    menuText.textContent = I18nManager.t('darkMode') || 'Dark Mode';
                }
            }
            const cfg = document.getElementById('cfgDarkTheme');
            if (cfg) cfg.checked = false;
        }
    }

    static init() {
        console.log('AquaGleam Car Wash POS initializing...');

        // Requirement 3: Override native browser alert with app styled in-app alert dialog
        window.alert = (msg) => {
            this.showAppAlert(msg);
        };

        // Theme initialization (Light theme by default, dark only if selected)
        this.applyTheme();
        this.applyLayoutPreference();

        // 0. Initialize FontAwesome Icon Library & Media Cache
        this.initIconLibrary();
        if (typeof PosImageCache !== 'undefined') {
            PosImageCache.init().then(() => {
                const cat = PosStorage.getCatalog();
                if (cat && cat.products) {
                    this.syncProductImagesSilently(cat.products);
                }
            });
        }
        this.updatePicturesToggleUI();

        // 1. Initialize Language & Shop Branding
        I18nManager.applyToDOM();
        this.applyShopBranding();
        this.renderCategories();
        this.populateCrewDropdowns();

        // 2. Setup Event Listeners
        this.bindEvents();
        this.initAutoScrollbars();

        // 3. Monitor Online / Offline Network Status & Auto-Sync Engine
        this.setupNetworkMonitor();

        // 4. Check for active staff session
        this.checkSession();

        // 5. Populate Settings Modal Form
        this.loadSettingsForm();

        // 6. Test initial connection & sync catalog
        this.checkConnectionHealth();
        this.updatePendingSyncBadge();
        this.updateCatalogSyncStatus();

        // 7. If the POS has never been connected, show settings automatically on first open (only when unauthenticated)
        const hasConnected = localStorage.getItem('carwash_pos_has_connected');
        if (hasConnected !== 'true' && !this.currentUser) {
            setTimeout(() => {
                if (this.currentUser) return;
                this.loadSettingsForm();
                this.showAlert(
                    'settingsAlert',
                    {
                        type: 'info',
                        title: 'សូមស្វាគមន៍ (Welcome)!',
                        message: 'សូមពិនិត្យអាសយដ្ឋាន Back Office, Device ID, និង Device Key រួចចុច "Test Link" ដើម្បីភ្ជាប់ទំនាក់ទំនងដំបូង។'
                    }
                );
                document.getElementById('modalSettings')?.classList.add('open');
            }, 350);
        }

        // 8. Register Service Worker (PWA)
        this.registerServiceWorker();

        // 9. Live Digital Clock in Header (HH:MM:SS)
        setInterval(() => {
            const now = new Date();
            const timeStr = now.toTimeString().split(' ')[0];
            const el = document.querySelector('#catalogLastUpdatedText .sync-time');
            if (el) el.textContent = timeStr;
        }, 1000);
    }

    static registerServiceWorker() {
        const isLocalhost = window.location.hostname === 'localhost' ||
            window.location.hostname === '127.0.0.1' ||
            window.location.hostname === '::1';
        const isHttps = window.location.protocol === 'https:';

        if (!('serviceWorker' in navigator)) {
            return;
        }

        // SW must register only over HTTPS or localhost/127.0.0.1; skip silently on plain LAN http
        if (!isHttps && !isLocalhost) {
            return;
        }

        navigator.serviceWorker.register('./sw.js', { scope: './' })
            .then((reg) => {
                // If a new worker is already waiting (e.g. refreshed page while waiting)
                if (reg.waiting) {
                    PosApp.showUpdateToast(reg.waiting);
                }

                reg.addEventListener('updatefound', () => {
                    const newWorker = reg.installing;
                    if (!newWorker) return;

                    newWorker.addEventListener('statechange', () => {
                        if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                            PosApp.showUpdateToast(newWorker);
                        }
                    });
                });
            })
            .catch((err) => {
                console.warn('SW registration failed:', err);
            });

        let refreshing = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!refreshing) {
                refreshing = true;
                window.location.reload();
            }
        });
    }

    /**
     * Modern auto-hiding overlay scrollbars:
     * Scrollbars remain invisible when idle / resting (matching the GotPOS clean look).
     * When actively scrolling, wheeling, or hovering, the scrollbar displays with
     * smooth opacity, and automatically fades out when scrolling stops.
     */
    static initAutoScrollbars() {
        const scrollTimers = new WeakMap();

        const triggerScrolling = (el) => {
            if (!el || el === document || el === document.documentElement || el === document.body) return;
            if (!(el instanceof HTMLElement)) return;

            let scrollable = el;
            if (scrollable.scrollHeight <= scrollable.clientHeight && scrollable.scrollWidth <= scrollable.clientWidth) {
                scrollable = el.closest('.catalog-grid-wrap, .category-list-scroll, .category-vertical-sidebar, .cart-items-list, .customer-dropdown, .saved-cust-list-wrap, .washer-queue-scroll-area, .modal-body');
            }
            if (!scrollable) return;

            scrollable.classList.add('is-scrolling');

            // If the element is inside the category vertical sidebar, ensure both parent sidebar and list wrap get .is-scrolling
            if (scrollable.classList.contains('category-vertical-sidebar')) {
                const list = scrollable.querySelector('.category-list-scroll');
                if (list) {
                    list.classList.add('is-scrolling');
                    const prevList = scrollTimers.get(list);
                    if (prevList) clearTimeout(prevList);
                    scrollTimers.set(list, setTimeout(() => {
                        list.classList.remove('is-scrolling');
                        scrollTimers.delete(list);
                    }, 800));
                }
            } else if (scrollable.classList.contains('category-list-scroll')) {
                const sidebar = scrollable.closest('.category-vertical-sidebar');
                if (sidebar) {
                    sidebar.classList.add('is-scrolling');
                    const prevSidebar = scrollTimers.get(sidebar);
                    if (prevSidebar) clearTimeout(prevSidebar);
                    scrollTimers.set(sidebar, setTimeout(() => {
                        sidebar.classList.remove('is-scrolling');
                        scrollTimers.delete(sidebar);
                    }, 800));
                }
            }

            const prev = scrollTimers.get(scrollable);
            if (prev) clearTimeout(prev);

            const timer = setTimeout(() => {
                scrollable.classList.remove('is-scrolling');
                scrollTimers.delete(scrollable);
            }, 800);

            scrollTimers.set(scrollable, timer);
        };

        window.addEventListener('scroll', (e) => {
            triggerScrolling(e.target);
        }, { capture: true, passive: true });

        window.addEventListener('wheel', (e) => {
            triggerScrolling(e.target);
        }, { capture: true, passive: true });

        window.addEventListener('touchmove', (e) => {
            triggerScrolling(e.target);
        }, { capture: true, passive: true });
    }

    static showUpdateToast(worker) {
        let toast = document.getElementById('posUpdateToast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'posUpdateToast';
            toast.style.cssText = 'position: fixed; bottom: 24px; right: 24px; z-index: 99999; background: #0284c7; color: #ffffff; padding: 12px 20px; border-radius: 8px; box-shadow: 0 10px 25px rgba(0,0,0,0.3); font-weight: 600; font-size: 15px; cursor: pointer; display: flex; align-items: center; gap: 10px; transition: transform 0.2s ease, opacity 0.2s ease;';
            toast.innerHTML = '<i class="fa-solid fa-arrows-rotate fa-spin-pulse"></i> <span>New version available - tap to reload</span>';
            document.body.appendChild(toast);
        }
        toast.style.display = 'flex';
        toast.onclick = () => {
            if (worker) {
                worker.postMessage({ action: 'skipWaiting' });
            } else {
                window.location.reload();
            }
        };

        const alertContent = document.getElementById('posNoticeAlertContent');
        const alertBox = document.getElementById('posNoticeAlert');
        if (alertBox && alertContent) {
            alertContent.innerHTML = '<i class="fa-solid fa-arrows-rotate"></i> <span>New version available - tap to reload</span>';
            alertBox.className = 'alert alert-info';
            alertBox.style.display = 'flex';
            alertBox.style.cursor = 'pointer';
            alertBox.onclick = () => {
                if (worker) {
                    worker.postMessage({ action: 'skipWaiting' });
                } else {
                    window.location.reload();
                }
            };
        }
    }

    static startLiveClock() {
        const update = () => {
            const dateEl = document.getElementById('topbarDateText');
            const timeEl = document.getElementById('topbarTimeText');
            if (!dateEl || !timeEl) return;

            const now = new Date();
            const isKm = (I18nManager.getLang() === 'km');

            try {
                const timeStr = now.toLocaleTimeString(isKm ? 'km-KH' : 'en-US', {
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: true
                });
                const dateStr = now.toLocaleDateString(isKm ? 'km-KH' : 'en-US', {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                    year: 'numeric'
                });
                dateEl.textContent = dateStr;
                timeEl.textContent = timeStr;
                const gotDateEl = document.getElementById("gotposLiveDate");
                const gotTimeEl = document.getElementById("gotposLiveTime");
                if (gotDateEl) {
                    try {
                        gotDateEl.textContent = now.toLocaleDateString("en-US", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
                    } catch (e) { gotDateEl.textContent = now.toDateString(); }
                }
                if (gotTimeEl) {
                    try {
                        gotTimeEl.textContent = now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true });
                    } catch (e) { gotTimeEl.textContent = now.toTimeString().slice(0, 5); }
                }
            } catch (e) {
                dateEl.textContent = now.toLocaleDateString();
                timeEl.textContent = now.toLocaleTimeString();
            }
        };

        update();
        if (!this._clockInterval) {
            this._clockInterval = setInterval(update, 1000);
        }
    }

    static switchLanguage(targetLang) {
        const current = I18nManager.getLang();
        const next = targetLang || (current === 'km' ? 'en' : 'km');
        if (next !== current) {
            I18nManager.setLang(next);
            this.onLanguageChanged();
        }
    }

    static onLanguageChanged() {
        this.updateUserHeaderInfo();
        this.applyShopBranding();
        this.updateCatalogSyncStatus();
        this.calculateDrawerVariance();
        this.updateLayoutSettingsUI();
        this.startLiveClock();

        if (!this.currentUser) return;

        const current = this.currentView || 'pos';
        const activeSection = document.getElementById(`view${current.charAt(0).toUpperCase() + current.slice(1)}`);
        const prevScroll = activeSection ? activeSection.scrollTop : 0;

        if (current === 'pos') {
            this.renderCategories();
            this.renderCatalog();
            this.renderCart();
            this.populateCrewDropdowns();
        } else if (current === 'queue') {
            this.renderJobQueue();
        } else if (current === 'orders') {
            const search = document.getElementById('searchOrdersPlateInput')?.value.trim() || '';
            this.renderTodayOrders(search, this.currentOrderFilter || 'all', true);
        } else if (current === 'oil') {
            this.renderOilReminders();
        } else if (current === 'close') {
            this.renderDailyClose();
        } else if (current === 'washer') {
            this.renderWasherScreen();
        } else if (current === 'mechanic') {
            this.renderMechanicScreen();
        } else if (current === 'appointments') {
            this.renderFilteredAppointments();
        }

        if (activeSection) {
            requestAnimationFrame(() => {
                activeSection.scrollTop = prevScroll;
            });
        }
    }

    static handleGlobalSearch(query) {
        const q = (query !== undefined ? query : (document.getElementById('posGlobalSearchInput')?.value || '')).trim().toLowerCase();
        const cards = document.querySelectorAll('#catalogGrid .pos-item-card');
        const catalogGrid = document.getElementById('catalogGrid');
        const clearBtn = document.getElementById('btnPosSearchClear');

        if (clearBtn) {
            clearBtn.style.display = q ? 'inline-flex' : 'none';
        }

        let visibleCount = 0;
        cards.forEach(card => {
            if (!q) {
                card.classList.remove('is-search-hidden');
                card.style.removeProperty('display');
                visibleCount++;
                return;
            }
            const nameKm = (card.querySelector('.item-name-km')?.textContent || '').toLowerCase();
            const nameEn = (card.querySelector('.item-name-en')?.textContent || '').toLowerCase();
            const badgeType = (card.querySelector('.card-tag-type')?.textContent || '').toLowerCase();
            const brand = (card.getAttribute('data-brand') || '').toLowerCase();
            const category = (card.getAttribute('data-category') || '').toLowerCase();
            const svcId = (card.getAttribute('data-svc-id') || '').toLowerCase();
            const prodId = (card.getAttribute('data-prod-id') || '').toLowerCase();

            const matches = nameKm.includes(q) || 
                            nameEn.includes(q) || 
                            badgeType.includes(q) || 
                            brand.includes(q) || 
                            category.includes(q) ||
                            (svcId && (svcId === q || svcId.includes(q))) || 
                            (prodId && (prodId === q || prodId.includes(q)));

            if (matches) {
                card.classList.remove('is-search-hidden');
                card.style.removeProperty('display');
                visibleCount++;
            } else {
                card.classList.add('is-search-hidden');
                card.style.setProperty('display', 'none', 'important');
            }
        });

        // Hide catalog-level empty messages while searching and restore them on clear.
        catalogGrid?.querySelectorAll('.pos-catalog-empty-state').forEach((state) => {
            state.style.display = q ? 'none' : '';
        });

        // Handle Empty State Notice inside catalog grid
        let emptyState = document.getElementById('posCatalogSearchEmpty');
        if (visibleCount === 0 && q) {
            if (!emptyState && catalogGrid) {
                emptyState = document.createElement('div');
                emptyState.id = 'posCatalogSearchEmpty';
                emptyState.className = 'pos-search-empty-state';
                catalogGrid.appendChild(emptyState);
            }
            if (emptyState) {
                const isKm = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km');
                emptyState.innerHTML = `
                    <div class="pos-search-empty-icon"><i class="fa-solid fa-magnifying-glass"></i></div>
                    <div class="pos-search-empty-title">${isKm ? 'រកមិនឃើញទំនិញ ឬសេវាកម្ម' : 'No matching items found'}</div>
                    <div class="pos-search-empty-desc">${isKm ? `គ្មានលទ្ធផលត្រូវគ្នានឹង "${this.escapeHtml(q)}"` : `No catalog items match "${this.escapeHtml(q)}"`}</div>
                    <button type="button" class="pos-search-empty-btn" onclick="PosApp.clearGlobalSearch()">
                        <i class="fa-solid fa-rotate-left"></i> ${isKm ? 'សម្អាតការស្វែងរក' : 'Clear search'}
                    </button>
                `;
                const catalog = PosStorage.getCatalog() || {};
                const serviceSearchMatch = this.isWalkInGuestSelected() && (catalog.services || []).some((service) => {
                    if (!this.itemMatchesCategory(service, 'service')) return false;
                    return [service.name_en, service.name_km, service.category, service.id]
                        .some(value => String(value || '').toLowerCase().includes(q));
                });
                if (serviceSearchMatch) {
                    const title = emptyState.querySelector('.pos-search-empty-title');
                    const description = emptyState.querySelector('.pos-search-empty-desc');
                    if (title) title.textContent = 'Please select a customer to see services.';
                    if (description) description.textContent = 'Select or add a customer before searching for services.';
                }
                emptyState.style.display = 'flex';
            }
        } else if (emptyState) {
            emptyState.style.display = 'none';
        }
    }

    static clearGlobalSearch() {
        const input = document.getElementById('posGlobalSearchInput');
        if (input) {
            input.value = '';
            this.handleGlobalSearch('');
            this.updateVirtualKeyboardPreview();
            input.focus();
        }
    }

    static handleSearchEnterAction() {
        const input = document.getElementById('posGlobalSearchInput');
        const q = (input?.value || '').trim();
        if (!q) return;

        const visibleCards = Array.from(document.querySelectorAll('#catalogGrid .pos-item-card:not(.is-search-hidden)'));

        // Check if there is an exact ID match first
        let targetCard = visibleCards.find(c => {
            const sId = c.getAttribute('data-svc-id');
            const pId = c.getAttribute('data-prod-id');
            return (sId && sId.toLowerCase() === q.toLowerCase()) || (pId && pId.toLowerCase() === q.toLowerCase());
        });

        // If no exact ID match but only 1 card is visible, select that one
        if (!targetCard && visibleCards.length === 1) {
            targetCard = visibleCards[0];
        }

        if (targetCard) {
            const sId = targetCard.getAttribute('data-svc-id');
            const pId = targetCard.getAttribute('data-prod-id');
            const itemName = targetCard.querySelector('.item-name-km')?.textContent || 
                             targetCard.querySelector('.item-name-en')?.textContent || 'Item';

            if (sId) {
                this.addServiceToCart(parseInt(sId));
            } else if (pId) {
                this.addProductToCart(parseInt(pId));
            }

            const isKm = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km');
            this.showToastNotice(isKm ? `បានបន្ថែម "${itemName}" ទៅកន្រ្តក` : `Added "${itemName}" to cart`, 'success');

            // Clear search to show full catalog again
            this.clearGlobalSearch();
        } else if (visibleCards.length > 1) {
            const isKm = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km');
            this.showToastNotice(
                isKm ? `មាន ${visibleCards.length} មុខទំនិញស្របគ្នា សូមចុចជ្រើសរើស` : `${visibleCards.length} items found. Click to select.`,
                'info'
            );
        } else {
            const isKm = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km');
            this.showToastNotice(
                isKm ? `រកមិនឃើញមុខទំនិញសម្រាប់ "${q}"` : `No item found for "${q}"`,
                'warning'
            );
        }
    }

    // ========================================================
    // POS ON-SCREEN VIRTUAL TOUCH KEYBOARD
    // ========================================================
    static openVirtualKeyboard() {
        const kb = document.getElementById('posVirtualKeyboard');
        const btn = document.getElementById('btnPosVirtualKeyboard');
        if (!kb) return;

        this.isVirtualKeyboardOpen = true;
        kb.style.display = 'block';
        if (btn) btn.classList.add('active');

        // Apply saved dragged position or default dock position
        if (this.virtualKeyboardPos && typeof this.virtualKeyboardPos.left === 'number') {
            kb.style.setProperty('bottom', 'auto', 'important');
            kb.style.setProperty('transform', 'none', 'important');
            kb.style.setProperty('left', this.virtualKeyboardPos.left + 'px', 'important');
            kb.style.setProperty('top', this.virtualKeyboardPos.top + 'px', 'important');
        } else {
            kb.style.setProperty('top', 'auto', 'important');
            kb.style.setProperty('bottom', '14px', 'important');
            kb.style.setProperty('left', 'calc(50vw - 190px)', 'important');
            kb.style.setProperty('transform', 'translateX(-50%)', 'important');
        }

        // Match keyboard language with app language if not in symbols mode
        if (!this.virtualKeyboardLang || this.virtualKeyboardLang === '123') {
            const sysLang = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km') ? 'km' : 'en';
            this.virtualKeyboardLang = sysLang;
        }

        this.renderVirtualKeyboardKeys();
        this.updateVirtualKeyboardPreview();
        this.initDraggableVirtualKeyboard();
    }

    static resetVirtualKeyboardPos() {
        const kb = document.getElementById('posVirtualKeyboard');
        if (!kb) return;
        this.virtualKeyboardPos = null;
        kb.style.setProperty('top', 'auto', 'important');
        kb.style.setProperty('bottom', '14px', 'important');
        kb.style.setProperty('left', 'calc(50vw - 190px)', 'important');
        kb.style.setProperty('transform', 'translateX(-50%)', 'important');
    }

    static initDraggableVirtualKeyboard() {
        const kb = document.getElementById('posVirtualKeyboard');
        const header = document.getElementById('posVkDragHeader');
        if (!kb || !header || this._draggableKbInitialized) return;
        this._draggableKbInitialized = true;

        let isDragging = false;
        let startX = 0;
        let startY = 0;
        let initialLeft = 0;
        let initialTop = 0;

        const startDrag = (clientX, clientY, target) => {
            // Do not initiate drag if user clicked interactive buttons or preview
            if (target.closest('button') || target.closest('input') || target.closest('.pos-vk-preview-wrap')) {
                return false;
            }

            isDragging = true;
            startX = clientX;
            startY = clientY;

            const rect = kb.getBoundingClientRect();
            initialLeft = Math.round(rect.left);
            initialTop = Math.round(rect.top);

            // Switch to fixed px position smoothly without position jump
            kb.style.setProperty('bottom', 'auto', 'important');
            kb.style.setProperty('transform', 'none', 'important');
            kb.style.setProperty('left', initialLeft + 'px', 'important');
            kb.style.setProperty('top', initialTop + 'px', 'important');

            kb.classList.add('is-dragging');
            document.body.classList.add('pos-vk-dragging');
            return true;
        };

        const moveDrag = (clientX, clientY) => {
            if (!isDragging) return;
            const dx = clientX - startX;
            const dy = clientY - startY;

            const rect = kb.getBoundingClientRect();
            const minLeft = 8;
            const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
            const minTop = 8;
            const maxTop = Math.max(8, window.innerHeight - rect.height - 8);

            const newLeft = Math.max(minLeft, Math.min(maxLeft, initialLeft + dx));
            const newTop = Math.max(minTop, Math.min(maxTop, initialTop + dy));

            kb.style.setProperty('left', newLeft + 'px', 'important');
            kb.style.setProperty('top', newTop + 'px', 'important');
        };

        const endDrag = () => {
            if (!isDragging) return;
            isDragging = false;
            kb.classList.remove('is-dragging');
            document.body.classList.remove('pos-vk-dragging');

            const rect = kb.getBoundingClientRect();
            PosApp.virtualKeyboardPos = {
                left: Math.round(rect.left),
                top: Math.round(rect.top)
            };
        };

        // Mouse Drag Events
        header.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            if (startDrag(e.clientX, e.clientY, e.target)) {
                e.preventDefault();
            }
        });

        window.addEventListener('mousemove', (e) => {
            if (isDragging) {
                e.preventDefault();
                moveDrag(e.clientX, e.clientY);
            }
        });

        window.addEventListener('mouseup', () => {
            if (isDragging) endDrag();
        });

        // Touch Drag Events (Touchscreen POS Monitors / Tablets)
        header.addEventListener('touchstart', (e) => {
            const touch = e.touches[0];
            if (touch && startDrag(touch.clientX, touch.clientY, e.target)) {
                e.preventDefault();
            }
        }, { passive: false });

        window.addEventListener('touchmove', (e) => {
            if (isDragging && e.touches.length > 0) {
                e.preventDefault();
                const touch = e.touches[0];
                moveDrag(touch.clientX, touch.clientY);
            }
        }, { passive: false });

        window.addEventListener('touchend', () => {
            if (isDragging) endDrag();
        });

        // Double-click header to reset position to bottom center dock
        header.addEventListener('dblclick', (e) => {
            if (!e.target.closest('button')) {
                PosApp.resetVirtualKeyboardPos();
            }
        });
    }

    static closeVirtualKeyboard() {
        const kb = document.getElementById('posVirtualKeyboard');
        const btn = document.getElementById('btnPosVirtualKeyboard');
        if (!kb) return;

        this.isVirtualKeyboardOpen = false;
        kb.style.display = 'none';
        if (btn) btn.classList.remove('active');
    }

    static toggleVirtualKeyboard() {
        if (this.isVirtualKeyboardOpen) {
            this.closeVirtualKeyboard();
        } else {
            this.openVirtualKeyboard();
        }
    }

    static updateVirtualKeyboardPreview() {
        const searchInput = document.getElementById('posGlobalSearchInput');
        const preview = document.getElementById('posVkInputPreview');
        if (preview && searchInput) {
            preview.textContent = searchInput.value || '';
        }
    }

    static renderVirtualKeyboardKeys() {
        const container = document.getElementById('posVkKeys');
        const langLabel = document.getElementById('posVkLangLabel');
        if (!container) return;

        if (langLabel) {
            langLabel.textContent = this.virtualKeyboardLang.toUpperCase();
        }

        let rows = [];

        if (this.virtualKeyboardLang === 'en') {
            const shift = this.virtualKeyboardShift;
            rows = [
                ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
                shift 
                    ? ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P']
                    : ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
                shift
                    ? ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L']
                    : ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
                [
                    { type: 'shift', label: '<i class="fa-solid fa-arrow-up"></i>', active: shift, class: 'key-shift key-fn' },
                    ...(shift 
                        ? ['Z', 'X', 'C', 'V', 'B', 'N', 'M']
                        : ['z', 'x', 'c', 'v', 'b', 'n', 'm']),
                    { type: 'backspace', label: '<i class="fa-solid fa-delete-left"></i>', class: 'key-backspace' }
                ],
                [
                    { type: 'mode_123', label: '?123', class: 'key-fn' },
                    { type: 'space', label: 'Space', class: 'key-space' },
                    '.',
                    { type: 'enter', label: '<i class="fa-solid fa-magnifying-glass"></i> Search', class: 'key-enter' }
                ]
            ];
        } else if (this.virtualKeyboardLang === 'km') {
            const shift = this.virtualKeyboardShift;
            rows = [
                ['១', '២', '៣', '៤', '៥', '៦', '៧', '៨', '៩', '០'],
                shift
                    ? ['ឌ', 'ធ', 'ឈ', 'ញ', 'ឫ', 'ឭ', 'ូ', 'ី', 'ៅ', 'ភ']
                    : ['ឆ', 'ឹ', 'េ', 'រ', 'ត', 'យ', 'ុ', 'ិ', 'ោ', 'ផ'],
                shift
                    ? ['ាំ', 'ស៊', 'ឍ', 'អ', 'ះ', 'គ', 'ខ', 'ឡ', 'ើ', '៌']
                    : ['ា', 'ស', 'ដ', 'ថ', 'ង', 'ហ', '្', 'ជ', 'ក', 'ល'],
                [
                    { type: 'shift', label: '<i class="fa-solid fa-arrow-up"></i>', active: shift, class: 'key-shift key-fn' },
                    ...(shift
                        ? ['ព', 'ភ', 'ណ', 'យ', 'វ', 'ង', 'ហ']
                        : ['ឋ', 'ខ', 'ច', 'វ', 'ប', 'ន', 'ម']),
                    { type: 'backspace', label: '<i class="fa-solid fa-delete-left"></i>', class: 'key-backspace' }
                ],
                [
                    { type: 'mode_123', label: '?123', class: 'key-fn' },
                    { type: 'space', label: 'ដកឃ្លា (Space)', class: 'key-space' },
                    '។',
                    { type: 'enter', label: '<i class="fa-solid fa-magnifying-glass"></i> ស្វែងរក', class: 'key-enter' }
                ]
            ];
        } else if (this.virtualKeyboardLang === '123') {
            rows = [
                ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
                ['@', '#', '$', '%', '&', '*', '-', '+', '=', '/'],
                ['(', ')', '<', '>', '!', '?', '"', '\'', ':', ';'],
                [
                    { type: 'mode_abc', label: 'ABC', class: 'key-fn' },
                    '_', ',', '.', '/', '\\', '~',
                    { type: 'backspace', label: '<i class="fa-solid fa-delete-left"></i>', class: 'key-backspace' }
                ],
                [
                    { type: 'mode_abc', label: 'ABC', class: 'key-fn' },
                    { type: 'space', label: 'Space', class: 'key-space' },
                    '-',
                    { type: 'enter', label: '<i class="fa-solid fa-magnifying-glass"></i> Search', class: 'key-enter' }
                ]
            ];
        }

        let html = '';
        rows.forEach(r => {
            html += '<div class="pos-vk-row">';
            r.forEach(k => {
                if (typeof k === 'string') {
                    html += `<button type="button" class="pos-vk-key" data-char="${this.escapeHtml(k)}">${this.escapeHtml(k)}</button>`;
                } else {
                    const extraClass = (k.class || '') + (k.active ? ' active' : '');
                    html += `<button type="button" class="pos-vk-key ${extraClass}" data-action="${k.type}">${k.label}</button>`;
                }
            });
            html += '</div>';
        });

        container.innerHTML = html;

        // Bind Key Clicks
        container.querySelectorAll('.pos-vk-key').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const char = btn.getAttribute('data-char');
                const action = btn.getAttribute('data-action');
                if (char) {
                    this.handleVirtualKeyPress('char', char);
                } else if (action) {
                    this.handleVirtualKeyPress(action);
                }
            });
        });
    }

    static handleVirtualKeyPress(action, charVal) {
        const searchInput = document.getElementById('posGlobalSearchInput');
        if (!searchInput) return;

        if (action === 'char') {
            searchInput.value += charVal;
            if (this.virtualKeyboardShift) {
                this.virtualKeyboardShift = false;
                this.renderVirtualKeyboardKeys();
            }
            this.handleGlobalSearch(searchInput.value);
            this.updateVirtualKeyboardPreview();
        } else if (action === 'space') {
            searchInput.value += ' ';
            this.handleGlobalSearch(searchInput.value);
            this.updateVirtualKeyboardPreview();
        } else if (action === 'backspace') {
            searchInput.value = searchInput.value.slice(0, -1);
            this.handleGlobalSearch(searchInput.value);
            this.updateVirtualKeyboardPreview();
        } else if (action === 'shift') {
            this.virtualKeyboardShift = !this.virtualKeyboardShift;
            this.renderVirtualKeyboardKeys();
        } else if (action === 'mode_123') {
            this.virtualKeyboardLang = '123';
            this.renderVirtualKeyboardKeys();
        } else if (action === 'mode_abc') {
            const sysLang = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km') ? 'km' : 'en';
            this.virtualKeyboardLang = sysLang;
            this.renderVirtualKeyboardKeys();
        } else if (action === 'enter') {
            this.handleSearchEnterAction();
            this.updateVirtualKeyboardPreview();
        }
    }

    static bindEvents() {
        // Topbar Live Clock
        this.startLiveClock();

        // Language Switcher Helper Function
        const switchLanguage = (targetLang) => {
            const current = I18nManager.getLang();
            const next = targetLang || (current === 'km' ? 'en' : 'km');
            if (next !== current) {
                I18nManager.setLang(next);
                this.onLanguageChanged();
            }
        };

        // Language Toggle Button (Legacy/fallback)
        const btnLang = document.getElementById('btnLangToggle');
        if (btnLang) {
            btnLang.addEventListener('click', () => switchLanguage());
        }

        // Language Segmented Control Container & Buttons (ខ្មែរ / EN)
        const langSegmentedControl = document.getElementById('langSegmentedControl');
        const btnLangKm = document.getElementById('btnLangKm');
        const btnLangEn = document.getElementById('btnLangEn');

        if (btnLangKm) {
            btnLangKm.addEventListener('click', (e) => {
                e.stopPropagation();
                if (I18nManager.getLang() !== 'km') {
                    switchLanguage('km');
                } else {
                    switchLanguage('en');
                }
            });
        }
        if (btnLangEn) {
            btnLangEn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (I18nManager.getLang() !== 'en') {
                    switchLanguage('en');
                } else {
                    switchLanguage('km');
                }
            });
        }
        if (langSegmentedControl) {
            langSegmentedControl.addEventListener('click', (e) => {
                if (!e.target.closest('.lang-seg-btn')) {
                    switchLanguage();
                }
            });
        }

        // Fullscreen Toggle (Direct button & event listeners)
        const btnFs = document.getElementById('btnToggleFullscreen');
        if (btnFs) {
            btnFs.addEventListener('click', (e) => {
                e.stopPropagation();
                this.toggleFullscreen();
            });
        }
        ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'].forEach(evt => {
            document.addEventListener(evt, () => this.updateFullscreenIcons());
        });
        this.setupPrintFullscreenPersistence();

        // Topbar Theme Toggle Button
        const btnTheme = document.getElementById('btnToggleTheme');
        if (btnTheme) {
            btnTheme.addEventListener('click', () => {
                const cur = PosStorage.getTheme() || 'light';
                const next = (cur === 'dark') ? 'light' : 'dark';
                PosStorage.setTheme(next);
                this.applyTheme(next);
            });
        }

        // Topbar Menu Button & Popover
        const btnTopMenu = document.getElementById('btnTopMenu');
        const menuDropdown = document.getElementById('topbarMenuDropdown');
        if (btnTopMenu && menuDropdown) {
            btnTopMenu.addEventListener('click', (e) => {
                e.stopPropagation();
                const isShowing = (menuDropdown.style.display === 'block');
                menuDropdown.style.display = isShowing ? 'none' : 'block';
                btnTopMenu.classList.toggle('active', !isShowing);
            });
            document.addEventListener('click', (e) => {
                if (!e.target.closest('#topbarMenuWrapper')) {
                    menuDropdown.style.display = 'none';
                    btnTopMenu.classList.remove('active');
                }
            });
        }

        // Topbar Customer Selector Dropdown & Popover
        const btnCustDropdown = document.getElementById('btnCustomerDropdown');
        const popoverCust = document.getElementById('topbarCustomerPopover');
        if (btnCustDropdown && popoverCust) {
            btnCustDropdown.addEventListener('click', (e) => {
                e.stopPropagation();
                const isShowing = (popoverCust.style.display === 'block');
                popoverCust.style.display = isShowing ? 'none' : 'block';
                btnCustDropdown.classList.toggle('active', !isShowing);
                if (!isShowing) {
                    setTimeout(() => document.getElementById('custSearchInput')?.focus(), 60);
                }
            });
            document.addEventListener('click', (e) => {
                if (!e.target.closest('#topbarCustomerWrapper') && !e.target.closest('#modalCustomer')) {
                    popoverCust.style.display = 'none';
                    btnCustDropdown.classList.remove('active');
                }
            });
        }

        // POS Global Search Bar & Virtual Keyboard Events
        const posGlobalSearch = document.getElementById('posGlobalSearchInput');
        const btnPosSearchClear = document.getElementById('btnPosSearchClear');
        const btnPosVirtualKeyboard = document.getElementById('btnPosVirtualKeyboard');
        const posVkCloseBtn = document.getElementById('posVkCloseBtn');
        const posVkLangToggle = document.getElementById('posVkLangToggle');
        const posVkClearBtn = document.getElementById('posVkClearBtn');

        if (posGlobalSearch) {
            posGlobalSearch.addEventListener('input', (e) => {
                this.handleGlobalSearch(e.target.value);
                this.updateVirtualKeyboardPreview();
            });
            posGlobalSearch.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    this.handleSearchEnterAction();
                    this.updateVirtualKeyboardPreview();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    if (this.isVirtualKeyboardOpen) {
                        this.closeVirtualKeyboard();
                    } else {
                        this.clearGlobalSearch();
                        this.updateVirtualKeyboardPreview();
                    }
                }
            });
        }

        if (btnPosSearchClear) {
            btnPosSearchClear.addEventListener('click', () => {
                this.clearGlobalSearch();
                this.updateVirtualKeyboardPreview();
            });
        }

        if (btnPosVirtualKeyboard) {
            btnPosVirtualKeyboard.addEventListener('click', (e) => {
                e.stopPropagation();
                this.toggleVirtualKeyboard();
            });
        }

        if (posVkCloseBtn) {
            posVkCloseBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.closeVirtualKeyboard();
            });
        }

        if (posVkLangToggle) {
            posVkLangToggle.addEventListener('click', (e) => {
                e.stopPropagation();
                this.virtualKeyboardLang = (this.virtualKeyboardLang === 'km') ? 'en' : 'km';
                this.virtualKeyboardShift = false;
                this.renderVirtualKeyboardKeys();
            });
        }

        if (posVkClearBtn) {
            posVkClearBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.clearGlobalSearch();
                this.updateVirtualKeyboardPreview();
            });
        }

        const posVkResetPosBtn = document.getElementById('posVkResetPosBtn');
        if (posVkResetPosBtn) {
            posVkResetPosBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.resetVirtualKeyboardPos();
            });
        }

        // Initialize drag & drop support for Virtual Touch Keyboard
        this.initDraggableVirtualKeyboard();

        // Quick Category / Search Chips for Rapid Touch Typing
        document.querySelectorAll('#posVkQuickChips .pos-vk-chip').forEach(chip => {
            chip.addEventListener('click', (e) => {
                e.stopPropagation();
                const term = chip.getAttribute('data-search') || '';
                if (posGlobalSearch) {
                    posGlobalSearch.value = term;
                    this.handleGlobalSearch(term);
                    this.updateVirtualKeyboardPreview();
                }
            });
        });

        // Click outside virtual keyboard to dismiss
        document.addEventListener('click', (e) => {
            if (this.isVirtualKeyboardOpen &&
                !e.target.closest('#posVirtualKeyboard') &&
                !e.target.closest('#btnPosVirtualKeyboard') &&
                !e.target.closest('#posGlobalSearchInput')) {
                this.closeVirtualKeyboard();
            }
        });

        // Cart Action Pills (Clear, Saved/Queue, Discount)
        document.getElementById('btnCartPillClear')?.addEventListener('click', () => this.clearCart());
        document.getElementById('btnCartPillQueue')?.addEventListener('click', () => this.switchView('queue'));
        document.getElementById('btnCartPillDiscount')?.addEventListener('click', () => {
            this.openDiscountModal();
        });

        // Bottom Dock Actions (Quick Service, Hold Order)
        document.getElementById('btnQuickService')?.addEventListener('click', () => {
            if (!this.hasRegisteredCustomer()) {
                this.requireRegisteredCustomerForServices();
                return;
            }
            const catalog = PosStorage.getCatalog();
            const washSvc = catalog?.services?.find(s => !PosApp.isMechanicalService(s)) || catalog?.services?.[0];
            if (washSvc) {
                this.addServiceToCart(washSvc.id);
                this.showToastNotice(`Added Quick Service: ${washSvc.name_en || washSvc.name_km}`, 'success');
            }
        });
        document.getElementById('btnHoldOrder')?.addEventListener('click', () => {
            this.switchView('queue');
        });

        // Cart Discount Summary Row - Remove Button (x)
        document.getElementById('btnRemoveCartDiscount')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.setDiscount('0');
        });

        // Discount Modal Event Listeners
        document.getElementById('btnCloseDiscountModal')?.addEventListener('click', () => this.closeDiscountModal());
        document.getElementById('btnCancelDiscountModal')?.addEventListener('click', () => this.closeDiscountModal());
        document.getElementById('btnRemoveDiscountModal')?.addEventListener('click', () => {
            this.setDiscount('0');
            this.closeDiscountModal();
        });
        document.getElementById('btnApplyDiscountModal')?.addEventListener('click', () => {
            this.applyDiscountFromModal();
        });

        // Unit Switcher (% vs $)
        document.getElementById('btnDiscountUnitPercent')?.addEventListener('click', () => {
            this.setDiscountModalUnit('percent');
        });
        document.getElementById('btnDiscountUnitFixed')?.addEventListener('click', () => {
            this.setDiscountModalUnit('fixed');
        });

        // Quick choices in modal
        const modalDiscBtns = document.querySelectorAll('#modalDiscount .btn-modal-disc');
        modalDiscBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                modalDiscBtns.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                const customInput = document.getElementById('discountCustomInput');
                if (customInput) customInput.value = '';
                this.clearDiscountModalAlert();
                this.updateDiscountModalPreview();
            });
        });

        // Custom amount input
        const discCustomInput = document.getElementById('discountCustomInput');
        if (discCustomInput) {
            discCustomInput.addEventListener('input', () => {
                modalDiscBtns.forEach(b => b.classList.remove('active'));
                this.clearDiscountModalAlert();
                this.updateDiscountModalPreview();
            });
            discCustomInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    this.applyDiscountFromModal();
                }
            });
        }

        // Modal backdrop click and keyboard handling (Enter / Escape)
        const modalDisc = document.getElementById('modalDiscount');
        if (modalDisc) {
            modalDisc.addEventListener('click', (e) => {
                if (e.target === modalDisc) {
                    this.closeDiscountModal();
                }
            });
            modalDisc.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    this.closeDiscountModal();
                } else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
                    e.preventDefault();
                    this.applyDiscountFromModal();
                }
            });
        }

        // Modal backdrop click and keyboard handling for Billing History Modal
        const modalBilling = document.getElementById('modalBillingHistory');
        if (modalBilling) {
            modalBilling.addEventListener('click', (e) => {
                if (e.target === modalBilling) {
                    this.closeBillingHistoryModal();
                }
            });
            modalBilling.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    this.closeBillingHistoryModal();
                }
            });
        }

        // Modal backdrop click and keyboard handling for Queue Modal
        const modalQ = document.getElementById('modalQueue');
        if (modalQ) {
            modalQ.addEventListener('click', (e) => {
                if (e.target === modalQ) {
                    this.closeQueueModal();
                }
            });
            modalQ.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    this.closeQueueModal();
                }
            });
        }

        // Modal backdrop click and keyboard handling for Appointment Modal
        const modalAppt = document.getElementById('modalAppointment');
        if (modalAppt) {
            modalAppt.addEventListener('click', (e) => {
                if (e.target === modalAppt) {
                    this.closeAppointmentModal();
                }
            });
            modalAppt.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    this.closeAppointmentModal();
                }
            });
        }

        // Settings Modal Open / Close
        const btnOpenSettings = document.getElementById('btnOpenSettings');
        const btnCloseSettings = document.getElementById('btnCloseSettings');
        const btnCancelSettings = document.getElementById('btnCancelSettings');
        const modalSettings = document.getElementById('modalSettings');

        const openSettings = () => {
            this.loadSettingsForm();
            this.clearAlert('settingsAlert');
            document.getElementById('modalSettings')?.classList.add('open');
        };

        const closeSettings = () => {
            document.getElementById('modalSettings')?.classList.remove('open');
        };

        if (btnOpenSettings) {
            btnOpenSettings.addEventListener('click', openSettings);
        }
        const btnHeaderSettings = document.getElementById('btnHeaderSettings');
        if (btnHeaderSettings) {
            btnHeaderSettings.addEventListener('click', openSettings);
        }

        if (btnCloseSettings) {
            btnCloseSettings.addEventListener('click', closeSettings);
        }

        if (btnCancelSettings) {
            btnCancelSettings.addEventListener('click', closeSettings);
        }

        // Test Connection in Settings
        const btnTest = document.getElementById('btnTestConnection');
        if (btnTest) {
            btnTest.addEventListener('click', () => this.handleTestConnection());
        }

        // Device Locked Modal & Banner Action Buttons
        const btnDevSettings = document.getElementById('btnDeviceLockedSettings');
        if (btnDevSettings) {
            btnDevSettings.addEventListener('click', () => {
                openSettings();
                tabBtnBackoffice?.click();
                setTimeout(() => document.getElementById('cfgDeviceKey')?.focus(), 250);
            });
        }

        const btnBannerSettings = document.getElementById('btnBannerOpenSettings');
        if (btnBannerSettings) {
            btnBannerSettings.addEventListener('click', () => {
                openSettings();
                tabBtnBackoffice?.click();
                setTimeout(() => document.getElementById('cfgDeviceKey')?.focus(), 250);
            });
        }

        const btnDevRetry = document.getElementById('btnDeviceLockedRetry');
        if (btnDevRetry) {
            btnDevRetry.addEventListener('click', async () => {
                const icon = document.getElementById('iconDeviceLockedRetry');
                if (icon) icon.classList.add('fa-spin');
                try {
                    await this.checkConnectionHealth();
                } finally {
                    if (icon) setTimeout(() => icon.classList.remove('fa-spin'), 600);
                }
            });
        }

        // Tab switching in Settings Modal (Back Office vs Thermal Printer vs Layout)
        const tabBtnBackoffice = document.getElementById('tabBtnSettingsBackoffice');
        const tabBtnPrinter = document.getElementById('tabBtnSettingsPrinter');
        const tabBtnLayout = document.getElementById('tabBtnSettingsLayout');
        const paneBackoffice = document.getElementById('settingsPaneBackoffice');
        const panePrinter = document.getElementById('settingsPanePrinter');
        const paneLayout = document.getElementById('settingsPaneLayout');

        const switchSettingsTab = (tabName) => {
            if (tabBtnBackoffice) tabBtnBackoffice.className = (tabName === 'backoffice') ? 'btn btn-sm btn-primary' : 'btn btn-sm btn-outline';
            if (tabBtnPrinter) tabBtnPrinter.className = (tabName === 'printer') ? 'btn btn-sm btn-primary' : 'btn btn-sm btn-outline';
            if (tabBtnLayout) tabBtnLayout.className = (tabName === 'layout') ? 'btn btn-sm btn-primary' : 'btn btn-sm btn-outline';

            if (paneBackoffice) paneBackoffice.style.display = (tabName === 'backoffice') ? 'block' : 'none';
            if (panePrinter) panePrinter.style.display = (tabName === 'printer') ? 'block' : 'none';
            if (paneLayout) paneLayout.style.display = (tabName === 'layout') ? 'block' : 'none';
        };

        if (tabBtnBackoffice) tabBtnBackoffice.addEventListener('click', () => switchSettingsTab('backoffice'));
        if (tabBtnPrinter) tabBtnPrinter.addEventListener('click', () => switchSettingsTab('printer'));
        if (tabBtnLayout) tabBtnLayout.addEventListener('click', () => switchSettingsTab('layout'));

        // Layout Preview Cards Selection (Immediate live switch, no page reload)
        const cardRight = document.getElementById('layoutCardRight');
        const cardLeft = document.getElementById('layoutCardLeft');
        if (cardRight) {
            cardRight.addEventListener('click', () => {
                this.setLayoutPreference('right');
            });
        }
        if (cardLeft) {
            cardLeft.addEventListener('click', () => {
                this.setLayoutPreference('left');
            });
        }

        // Reset Layout to Default Button
        const btnResetLayout = document.getElementById('btnResetLayoutDefault');
        if (btnResetLayout) {
            btnResetLayout.addEventListener('click', () => {
                const staffId = this.currentUser?.id || this.currentUser?.username;
                PosStorage.resetLayoutPreference(staffId);
                this.applyLayoutPreference('right');
                this.showToast('success', I18nManager.t('layoutResetBtn') || 'Reset to Default');
            });
        }

        // Connection Type Change in Printer Settings
        const cfgPrinterType = document.getElementById('cfgPrinterType');
        if (cfgPrinterType) {
            cfgPrinterType.addEventListener('change', (e) => {
                const netGroup = document.getElementById('cfgPrinterNetworkGroup');
                if (netGroup) {
                    netGroup.style.display = (e.target.value === 'usb') ? 'none' : 'block';
                }
            });
        }

        // Test Printer button in Settings
        const btnTestPrinter = document.getElementById('btnTestPrinter');
        if (btnTestPrinter) {
            btnTestPrinter.addEventListener('click', () => this.handleTestPrinter());
        }

        // Save Settings
        const btnSaveSettings = document.getElementById('btnSaveSettings');
        if (btnSaveSettings) {
            btnSaveSettings.addEventListener('click', () => this.handleSaveSettings());
        }

        // Device Key Show/Hide Toggle & Paste Validation
        const cfgKeyEl = document.getElementById('cfgDeviceKey');
        const btnToggleKey = document.getElementById('btnToggleCfgDeviceKey');
        const iconToggleKey = document.getElementById('iconToggleCfgDeviceKey');
        if (btnToggleKey && cfgKeyEl) {
            btnToggleKey.addEventListener('click', () => {
                const isPass = cfgKeyEl.type === 'password';
                cfgKeyEl.type = isPass ? 'text' : 'password';
                if (iconToggleKey) {
                    iconToggleKey.className = isPass ? 'fa-solid fa-eye-slash' : 'fa-solid fa-eye';
                }
            });
        }
        if (cfgKeyEl) {
            cfgKeyEl.addEventListener('paste', (e) => {
                const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
                const clean = pasted.trim();
                if (clean && !clean.startsWith('pos_sec_')) {
                    e.preventDefault();
                    this.showAlert('settingsAlert', 'This is not a device key. The real key is shown only once when the device is created or its key is regenerated.', 'danger');
                }
            });
        }

        // Manual Refresh Catalog & Prices Button
        const btnManualSyncCatalog = document.getElementById('btnManualSyncCatalog');
        if (btnManualSyncCatalog) {
            btnManualSyncCatalog.addEventListener('click', () => {
                this.refreshCatalogSilently(true);
            });
        }
        const catalogSyncWrap = document.getElementById('catalogSyncWrap');
        if (catalogSyncWrap) {
            catalogSyncWrap.addEventListener('click', (e) => {
                if (e.target.closest('#btnManualSyncCatalog')) return;
                this.refreshCatalogSilently(true);
            });
        }

        // Staff Login Form
        const formLogin = document.getElementById('formLogin');
        if (formLogin) {
            formLogin.addEventListener('submit', (e) => {
                e.preventDefault();
                this.handleLogin();
            });
        }

        // 6-Digit PIN Keypad & Keyboard Listener (Requirement 1)
        this.bindPinEvents();

        // Auto-logout Idle Timer Activity Monitor (Requirement 3)
        this.setupIdleTimer();

        // Logout
        const btnLogout = document.getElementById('btnLogout');
        if (btnLogout) {
            btnLogout.addEventListener('click', () => this.handleLogout());
        }

        // Option A: User Profile Dropdown Menu in POS Header
        const userPill = document.getElementById('userPill');
        const userMenuDropdown = document.getElementById('userMenuDropdown');
        const userMenuContainer = document.getElementById('userMenuContainer');

        if (userPill && userMenuDropdown) {
            userPill.addEventListener('click', (e) => {
                e.stopPropagation();
                const isShowing = (userMenuDropdown.style.display === 'block');
                if (!isShowing) {
                    this.updateUserDropdownDetails();
                    userMenuDropdown.style.display = 'block';
                    userPill.classList.add('active');
                } else {
                    userMenuDropdown.style.display = 'none';
                    userPill.classList.remove('active');
                }
            });

            document.addEventListener('click', (e) => {
                if (userMenuContainer && !userMenuContainer.contains(e.target)) {
                    userMenuDropdown.style.display = 'none';
                    userPill.classList.remove('active');
                }
            });

            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && userMenuDropdown.style.display === 'block') {
                    userMenuDropdown.style.display = 'none';
                    userPill.classList.remove('active');
                }
            });

            // User Dropdown Action Items
            document.getElementById('userMenuLogout')?.addEventListener('click', () => {
                userMenuDropdown.style.display = 'none';
                userPill.classList.remove('active');
                this.handleLogout();
            });

            document.getElementById('userMenuSpotAudit')?.addEventListener('click', () => {
                userMenuDropdown.style.display = 'none';
                userPill.classList.remove('active');
                this.showSpotAuditOverlay();
            });

            document.getElementById('userMenuSettings')?.addEventListener('click', () => {
                userMenuDropdown.style.display = 'none';
                userPill.classList.remove('active');

                const curRole = (this.currentUser?.role || '').toLowerCase();
                const isManagerOrAdmin = ['owner', 'manager', 'admin', 'system_admin'].includes(curRole);

                if (isManagerOrAdmin) {
                    openSettings();
                } else {
                    const isKm = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km');
                    const title = isKm ? 'ការអនុញ្ញាតការកំណត់ (Settings Authorization)' : 'Settings Authorization';
                    const subtitle = isKm 
                        ? 'សូមបញ្ចូលឈ្មោះ និងលេខកូដសម្ងាត់ PIN របស់អ្នកគ្រប់គ្រង (Owner / Manager / Admin) ដើម្បីចូលទៅកាន់ការកំណត់'
                        : 'Enter Owner, Manager, or Admin username and 6-digit PIN to access Settings.';

                    this.requestManagerPin(
                        title,
                        subtitle,
                        () => {
                            openSettings();
                        }
                    );
                }
            });
        }

        // Header Menu Dropdown (Replaces individual topbar tool buttons)
        const btnHeaderMenu = document.getElementById('btnHeaderMenu');
        const headerMenuDropdown = document.getElementById('headerMenuDropdown');
        if (btnHeaderMenu && headerMenuDropdown) {
            btnHeaderMenu.addEventListener('click', (e) => {
                e.stopPropagation();
                const isShowing = (headerMenuDropdown.style.display === 'block');
                headerMenuDropdown.style.display = isShowing ? 'none' : 'block';
                btnHeaderMenu.classList.toggle('active', !isShowing);
                btnHeaderMenu.setAttribute('aria-expanded', !isShowing ? 'true' : 'false');
            });

            document.addEventListener('click', (e) => {
                if (!e.target.closest('#headerMenuWrapper')) {
                    headerMenuDropdown.style.display = 'none';
                    btnHeaderMenu.classList.remove('active');
                    btnHeaderMenu.setAttribute('aria-expanded', 'false');
                }
            });

            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && headerMenuDropdown.style.display === 'block') {
                    headerMenuDropdown.style.display = 'none';
                    btnHeaderMenu.classList.remove('active');
                    btnHeaderMenu.setAttribute('aria-expanded', 'false');
                }
            });

            document.getElementById('menuItemTheme')?.addEventListener('click', () => {
                headerMenuDropdown.style.display = 'none';
                btnHeaderMenu.classList.remove('active');
                btnHeaderMenu.setAttribute('aria-expanded', 'false');
                const cur = PosStorage.getTheme() || 'light';
                const next = (cur === 'dark') ? 'light' : 'dark';
                PosStorage.setTheme(next);
                this.applyTheme(next);
            });

            document.getElementById('menuItemFullscreen')?.addEventListener('click', () => {
                headerMenuDropdown.style.display = 'none';
                btnHeaderMenu.classList.remove('active');
                btnHeaderMenu.setAttribute('aria-expanded', 'false');
                this.toggleFullscreen();
            });

            document.getElementById('menuItemSettings')?.addEventListener('click', () => {
                headerMenuDropdown.style.display = 'none';
                btnHeaderMenu.classList.remove('active');
                btnHeaderMenu.setAttribute('aria-expanded', 'false');
                openSettings();
            });

            document.getElementById('menuItemLogout')?.addEventListener('click', () => {
                headerMenuDropdown.style.display = 'none';
                btnHeaderMenu.classList.remove('active');
                btnHeaderMenu.setAttribute('aria-expanded', 'false');
                this.handleLogout();
            });
        }

        // Navigation Tabs (POS, Queue, Close Day)
        const navTabs = document.querySelectorAll('.nav-tab');
        navTabs.forEach(tab => {
            tab.addEventListener('click', () => {
                const viewName = tab.getAttribute('data-view');
                this.switchView(viewName);
            });
        });

        // Offline Sync Badge Click (Opens Pending Orders & Failure Reasons Modal - Requirement 12)
        const syncBadge = document.getElementById('syncBadge');
        if (syncBadge) {
            syncBadge.addEventListener('click', () => {
                this.openPendingOrdersModal();
            });
        }

        // Vehicle Type Switcher Buttons (Requirement 1)
        const vBtns = document.querySelectorAll('.vehicle-btn');
        vBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                vBtns.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                const prevVType = this.selectedVehicleType;
                this.selectedVehicleType = btn.getAttribute('data-vtype');
                // Dim categories with no active items for this vehicle type & refresh catalog
                this.renderCategories();
                this.renderCatalog();
                if (prevVType !== this.selectedVehicleType) {
                    this.updateVehiclePricesInCart(true);
                }
            });
        });

        const cfgPic = document.getElementById('cfgShowPictures');
        if (cfgPic) {
            cfgPic.addEventListener('change', (e) => {
                const staffId = this.currentUser?.id || this.currentUser?.username;
                PosStorage.setShowPictures(e.target.checked, staffId);
                this.updatePicturesToggleUI();
                this.renderCatalog();
            });
        }
        const cfgDark = document.getElementById('cfgDarkTheme');
        if (cfgDark) {
            cfgDark.addEventListener('change', (e) => {
                PosStorage.setTheme(e.target.checked ? 'dark' : 'light');
                this.applyTheme();
            });
        }

        // Product Image Lightbox Preview Modal Listeners (Requirement 6)
        const modalPreview = document.getElementById('modalProductImagePreview');
        document.getElementById('btnCloseImagePreview')?.addEventListener('click', () => this.closeProductImageModal());
        document.getElementById('btnCancelImagePreview')?.addEventListener('click', () => this.closeProductImageModal());
        if (modalPreview) {
            modalPreview.addEventListener('click', (e) => {
                if (e.target === modalPreview) this.closeProductImageModal();
            });
        }
        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                this.closeProductImageModal();
            }
        });

        // Customer Search / Plate Input & Autocomplete (WP3 Task 1)
        const plateInput = document.getElementById('custPlateInput');
        const searchInput = document.getElementById('custSearchInput');
        const nameInput = document.getElementById('custNameInput');
        const phoneInput = document.getElementById('custPhoneInput');
        const activeIntakeInput = plateInput || searchInput;

        if (activeIntakeInput) {
            const handleIntakeInput = (e) => {
                const val = (e.target.value || '').toUpperCase();
                e.target.value = val;
                activeIntakeInput.classList.remove('has-error');
                const valMsg = document.getElementById('intakeValidationMsg');
                if (valMsg) valMsg.style.display = 'none';

                if (plateInput && searchInput && e.target === plateInput) {
                    searchInput.value = val;
                }

                // Update currentCustomer live from intake inputs
                const currentName = (nameInput?.value || '').trim() || 'Walk-in Guest';
                const currentPhone = (phoneInput?.value || '').trim();
                if (val.trim()) {
                    this.currentCustomer = {
                        ...(this.currentCustomer || {}),
                        plate: val.trim(),
                        name: currentName,
                        phone: currentPhone,
                        vehicle_type: this.selectedVehicleType
                    };
                }

                const panel = document.getElementById('panelSavedCustomers');
                if (panel && panel.style.display !== 'none') {
                    document.getElementById('custDropdown')?.classList.remove('open');
                    this.handleSavedCustomersSearch(val);
                } else {
                    this.handleCustomerSearch(val);
                }
            };

            activeIntakeInput.addEventListener('input', handleIntakeInput);
            if (searchInput && plateInput && searchInput !== plateInput) {
                searchInput.addEventListener('input', handleIntakeInput);
            }

            activeIntakeInput.addEventListener('focus', (e) => {
                const panel = document.getElementById('panelSavedCustomers');
                if (panel && panel.style.display !== 'none') {
                    document.getElementById('custDropdown')?.classList.remove('open');
                    this.handleSavedCustomersSearch(e.target.value);
                } else {
                    this.handleCustomerSearch(e.target.value);
                }
            });

            activeIntakeInput.addEventListener('keydown', (e) => {
                const dropdown = document.getElementById('custDropdown');
                const isDropdownOpen = dropdown && dropdown.classList.contains('open');

                if (isDropdownOpen) {
                    const rows = dropdown.querySelectorAll('.cust-search-row');
                    const total = rows.length;

                    if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        if (total > 0) {
                            this.custSearchHighlightedIndex = (this.custSearchHighlightedIndex + 1) % total;
                            this.updateCustSearchHighlight(rows);
                        }
                    } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        if (total > 0) {
                            this.custSearchHighlightedIndex = (this.custSearchHighlightedIndex - 1 + total) % total;
                            this.updateCustSearchHighlight(rows);
                        }
                    } else if (e.key === 'Enter') {
                        e.preventDefault();
                        if (total > 0) {
                            const targetIdx = this.custSearchHighlightedIndex >= 0 ? this.custSearchHighlightedIndex : 0;
                            const targetRow = rows[targetIdx];
                            if (targetRow) {
                                targetRow.click();
                            }
                        }
                    } else if (e.key === 'Escape') {
                        e.preventDefault();
                        dropdown.classList.remove('open');
                        this.custSearchHighlightedIndex = -1;
                    }
                }
            });

            document.addEventListener('click', (e) => {
                if (!e.target.closest('.search-box-wrap') && !e.target.closest('.intake-plate-field') && !e.target.closest('#modalSelectCustomer') && !e.target.closest('#gotposCustomerCard')) {
                    document.getElementById('custDropdown')?.classList.remove('open');
                    this.custSearchHighlightedIndex = -1;
                    this.closeSavedCustomersPanel();
                }
            });

            window.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    this.closeSavedCustomersPanel();
                    document.getElementById('custDropdown')?.classList.remove('open');
                    this.custSearchHighlightedIndex = -1;
                }
            });
        }

        if (nameInput) {
            nameInput.addEventListener('input', (e) => {
                if (this.currentCustomer) {
                    this.currentCustomer.name = e.target.value.trim() || 'Walk-in Guest';
                }
            });
        }

        if (phoneInput) {
            phoneInput.addEventListener('input', (e) => {
                if (this.currentCustomer) {
                    this.currentCustomer.phone = e.target.value.trim();
                }
            });
        }

        // Initialize Saved Customers Directory Panel
        this.initSavedCustomersPanel();

        // GOTPOS Customer Card Click & Reset
        const custCard = document.getElementById('gotposCustomerCard');
        if (custCard) {
            custCard.addEventListener('click', (e) => {
                e.stopPropagation();
                if (e.target.closest('#btnGotposResetCustomer')) {
                    this.resetCustomer();
                    return;
                }
                this.openCustomerSelectModal();
            });
        }
        const btnEditCust = document.getElementById('btnGotposEditCustomer');
        if (btnEditCust) {
            btnEditCust.addEventListener('click', (e) => {
                e.stopPropagation();
                this.openCustomerSelectModal();
            });
        }
        const btnResetCustCard = document.getElementById('btnGotposResetCustomer');
        if (btnResetCustCard) {
            btnResetCustCard.addEventListener('click', (e) => {
                e.stopPropagation();
                this.resetCustomer();
            });
        }
        this.updateGotposCustomerCard();

        // Walk-in Guest Button
        const btnWalkIn = document.getElementById('btnWalkIn');
        if (btnWalkIn) {
            btnWalkIn.addEventListener('click', () => this.setCustomerToWalkIn());
        }

        // Reset Selected Customer
        const btnResetCust = document.getElementById('btnResetCustomer');
        if (btnResetCust) {
            btnResetCust.addEventListener('click', () => this.resetCustomer());
        }

        // Customer Modal (Open & Close)
        const btnOpenNewCust = document.getElementById('btnOpenNewCustomerModal');
        const btnCloseCust = document.getElementById('btnCloseCustomerModal');
        const btnCancelCust = document.getElementById('btnCancelCustomerModal');
        const modalCustomer = document.getElementById('modalCustomer');

        if (btnOpenNewCust) {
            btnOpenNewCust.addEventListener('click', () => {
                document.getElementById('formAddCustomer').reset();
                const vtypeEl = document.getElementById('newCustVehicleType');
                if (vtypeEl) {
                    vtypeEl.value = this.selectedVehicleType;
                    vtypeEl.dispatchEvent(new Event('change'));
                }
                modalCustomer.classList.add('open');
            });
        }

        const closeCustModal = () => modalCustomer.classList.remove('open');
        if (btnCloseCust) btnCloseCust.addEventListener('click', closeCustModal);
        if (btnCancelCust) btnCancelCust.addEventListener('click', closeCustModal);

        // Save New Customer
        const btnSaveCust = document.getElementById('btnSaveNewCustomer');
        if (btnSaveCust) {
            btnSaveCust.addEventListener('click', () => this.handleSaveNewCustomer());
        }

        // Clear Cart Button
        const btnClearCart = document.getElementById('btnClearCart');
        if (btnClearCart) {
            btnClearCart.addEventListener('click', () => this.clearCart());
        }

        // Discount Buttons
        const discBtns = document.querySelectorAll('.disc-btn');
        discBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                discBtns.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                const val = btn.getAttribute('data-disc');
                this.setDiscount(val);
            });
        });

        // Checkout Button (Opens Payment Modal)
        const btnCheckout = document.getElementById('btnOpenCheckout');
        if (btnCheckout) {
            btnCheckout.addEventListener('click', () => {
                if (this.isDayClosed) {
                    this.showSaleBlockedNotice(I18nManager.t('salesBlockedDayClosed') || 'Register is closed for today! New sales are blocked until reopened by a manager.', true);
                    return;
                }
                this.openPaymentModal();
            });
        }

        // Payment Modal Tabs (Cash, ABA, KHQR)
        const payTabs = document.querySelectorAll('.pay-tab');
        payTabs.forEach(tab => {
            tab.addEventListener('click', () => {
                payTabs.forEach(t => t.classList.remove('active'));
                tab.classList.add('active');
                this.switchPaymentMethod(tab.getAttribute('data-method'));
            });
        });

        // Close Payment Modal
        const btnClosePay = document.getElementById('btnClosePaymentModal');
        const btnCancelPay = document.getElementById('btnCancelPaymentModal');
        const modalPayment = document.getElementById('modalPayment');
        const closePayModal = () => modalPayment.classList.remove('open');
        if (btnClosePay) btnClosePay.addEventListener('click', closePayModal);
        if (btnCancelPay) btnCancelPay.addEventListener('click', closePayModal);

        // Cash Tender Input
        const cashTender = document.getElementById('cashTenderInput');
        if (cashTender) {
            cashTender.addEventListener('input', () => this.calculateChange());
        }

        // Exact Cash Button
        const btnExact = document.getElementById('btnExactCash');
        if (btnExact) {
            btnExact.addEventListener('click', () => {
                const totals = this.calculateTotals();
                const payable = totals.totalUsd;
                document.getElementById('cashTenderInput').value = payable.toFixed(2);
                this.calculateChange();
            });
        }

        // Loyalty Points Redemption Buttons
        const btnUsePts = document.getElementById('btnUsePoints');
        if (btnUsePts) {
            btnUsePts.addEventListener('click', () => this.handleUseLoyaltyPoints());
        }
        const btnCancelPts = document.getElementById('btnCancelUsePoints');
        if (btnCancelPts) {
            btnCancelPts.addEventListener('click', () => this.handleCancelUseLoyaltyPoints());
        }

        // Confirm Payment & Print Button
        const btnConfirmPay = document.getElementById('btnConfirmPaymentAndPrint');
        if (btnConfirmPay) {
            btnConfirmPay.addEventListener('click', () => this.handleConfirmPayment());
        }

        // Receipt Modal Close & Direct Print
        const btnCloseReceipt = document.getElementById('btnCloseReceiptModal');
        const btnCloseReceiptBtn = document.getElementById('btnCloseReceiptBtn');
        const modalReceipt = document.getElementById('modalReceipt');
        const closeReceipt = async () => {
            modalReceipt.classList.remove('open');
            if (this.wasFullscreenPreferred && !this.isFullscreen()) {
                await this.enterFullscreen();
            }
        };
        if (btnCloseReceipt) btnCloseReceipt.addEventListener('click', closeReceipt);
        if (btnCloseReceiptBtn) btnCloseReceiptBtn.addEventListener('click', closeReceipt);
        modalReceipt?.addEventListener('click', (e) => {
            if (e.target === modalReceipt) closeReceipt();
        });

        const btnPrintDirect = document.getElementById('btnPrintReceiptDirect');
        if (btnPrintDirect) {
            btnPrintDirect.addEventListener('click', () => {
                this.handlePrintReceiptButton();
            });
        }

        const btnPrintWasher = document.getElementById('btnPrintWasherReceipt');
        if (btnPrintWasher) {
            btnPrintWasher.addEventListener('click', () => {
                const ord = this.currentReceiptOrder || this.lastCompletedOrder;
                if (ord) PosThermalPrinter.printWasherTicket(ord);
            });
        }

        // Customer Arrived Button in Receipt Modal (Requirement 1)
        const btnReceiptArrived = document.getElementById('btnReceiptCustomerArrived');
        if (btnReceiptArrived) {
            btnReceiptArrived.addEventListener('click', () => {
                this.handleReceiptCustomerArrived();
            });
        }

        // Notification Bell & Dropdown (Requirement 4)
        const btnNotifBell = document.getElementById('btnNotificationBell');
        const notifDropdown = document.getElementById('notificationDropdown');
        if (btnNotifBell && notifDropdown) {
            btnNotifBell.addEventListener('click', (e) => {
                e.stopPropagation();
                const isHidden = notifDropdown.style.display === 'none';
                notifDropdown.style.display = isHidden ? 'block' : 'none';
                if (isHidden) {
                    this.pollNotifications();
                }
            });
            document.addEventListener('click', (e) => {
                if (!e.target.closest('#notifBellWrapper')) {
                    notifDropdown.style.display = 'none';
                }
            });
        }
        const btnMarkAllRead = document.getElementById('btnMarkAllNotifsRead');
        if (btnMarkAllRead) {
            btnMarkAllRead.addEventListener('click', (e) => {
                e.stopPropagation();
                this.handleMarkAllNotifsRead();
            });
        }

        // Request Parts Modal (Requirement 3)
        const btnCloseReqParts = document.getElementById('btnCloseRequestPartsModal');
        const btnCancelReqParts = document.getElementById('btnCancelRequestParts');
        if (btnCloseReqParts) {
            btnCloseReqParts.addEventListener('click', () => {
                document.getElementById('modalRequestParts')?.classList.remove('open');
            });
        }
        if (btnCancelReqParts) {
            btnCancelReqParts.addEventListener('click', () => {
                document.getElementById('modalRequestParts')?.classList.remove('open');
            });
        }
        const btnSubmitReqParts = document.getElementById('btnSubmitRequestParts');
        if (btnSubmitReqParts) {
            btnSubmitReqParts.addEventListener('click', () => {
                this.handleSubmitRequestParts();
            });
        }
        const btnRefreshWasher = document.getElementById('btnRefreshWasherJobs');
        if (btnRefreshWasher) {
            btnRefreshWasher.addEventListener('click', () => {
                this.renderWasherScreen();
            });
        }
        const btnRefreshTech = document.getElementById('btnRefreshMechanicJobs');
        if (btnRefreshTech) {
            btnRefreshTech.addEventListener('click', () => {
                this.renderMechanicScreen();
            });
        }

        // Refresh Queue Button
        const btnRefreshQueue = document.getElementById('btnRefreshQueue');
        if (btnRefreshQueue) {
            btnRefreshQueue.addEventListener('click', () => this.renderJobQueue());
        }

        // Print Daily Closing Report Button
        const btnPrintDaily = document.getElementById('btnPrintDailyReport');
        if (btnPrintDaily) {
            btnPrintDaily.addEventListener('click', () => this.handlePrintDailyReport());
        }

        // Refresh Oil Reminders Button
        const btnRefreshOil = document.getElementById('btnRefreshOilReminders');
        if (btnRefreshOil) {
            btnRefreshOil.addEventListener('click', () => this.renderOilReminders());
        }


        // Cancel Order Modal Buttons
        const modalCancelOrder = document.getElementById('modalCancelOrder');
        const closeCancelModal = () => modalCancelOrder?.classList.remove('open');
        document.getElementById('btnCloseCancelModal')?.addEventListener('click', closeCancelModal);
        document.getElementById('btnDismissCancelModal')?.addEventListener('click', closeCancelModal);
        document.getElementById('btnConfirmCancelOrder')?.addEventListener('click', () => this.handleConfirmCancelOrder());
        document.getElementById('cancelReasonSelect')?.addEventListener('change', (e) => {
            const val = e.target.value;
            const noteWrap = document.getElementById('cancelReasonNoteWrap');
            const reqMark = document.getElementById('cancelReasonNoteReqMark');
            const noteInput = document.getElementById('cancelReasonNoteInput');
            if (noteWrap) {
                if (val === 'other') {
                    noteWrap.style.display = 'block';
                    if (reqMark) reqMark.style.display = 'inline';
                    if (noteInput) {
                        noteInput.placeholder = I18nManager.t('cancelNoteRequiredPlaceholder') || 'Mandatory explanation note for Other...';
                        noteInput.focus();
                    }
                } else if (val) {
                    noteWrap.style.display = 'block';
                    if (reqMark) reqMark.style.display = 'none';
                    if (noteInput) {
                        noteInput.placeholder = I18nManager.t('cancelNoteOptionalPlaceholder') || 'Optional note / details...';
                    }
                } else {
                    noteWrap.style.display = 'none';
                }
            }
        });

        // Pay Unpaid Order Modal Buttons
        const modalPayOrder = document.getElementById('modalPayOrder');
        const closePayOrder = () => modalPayOrder?.classList.remove('open');
        document.getElementById('btnClosePayOrderModal')?.addEventListener('click', closePayOrder);
        document.getElementById('btnCancelPayOrderModal')?.addEventListener('click', closePayOrder);
        document.getElementById('btnConfirmPayOrderSubmit')?.addEventListener('click', () => this.handleConfirmPayOrderSubmit());

        document.querySelectorAll('.pay-modal-method-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.pay-modal-method-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                const m = btn.getAttribute('data-pm');
                this.payingMethod = m;
                const cashRow = document.getElementById('payModalCashRow');
                const refRow = document.getElementById('payModalRefRow');
                const abaBox = document.getElementById('payModalAbaBox');
                const khqrBox = document.getElementById('payModalKhqrBox');

                if (cashRow) cashRow.style.display = (m === 'cash') ? 'block' : 'none';
                if (refRow) refRow.style.display = (m === 'cash') ? 'none' : 'block';

                const settings = this.getSettings();
                if (abaBox) {
                    abaBox.style.display = (m === 'aba') ? 'block' : 'none';
                    if (m === 'aba') {
                        const numEl = document.getElementById('payOrderAbaAccNum');
                        const nameEl = document.getElementById('payOrderAbaAccName');
                        if (numEl) numEl.textContent = settings.aba_account_num || '';
                        if (nameEl) nameEl.textContent = settings.aba_account_name || '';
                    }
                }
                if (khqrBox) {
                    khqrBox.style.display = (m === 'khqr') ? 'block' : 'none';
                    if (m === 'khqr') {
                        const khqrImgEl = document.getElementById('payOrderKhqrImageElement');
                        const khqrIconEl = document.getElementById('payOrderKhqrDefaultIcon');
                        const khqrSrc = PosStorage.getKhqrDataUri() || this.resolveAssetUrl(settings.khqr_url || settings.khqr_image);
                        if (khqrSrc && khqrImgEl) {
                            khqrImgEl.src = khqrSrc;
                            khqrImgEl.style.display = 'block';
                            if (khqrIconEl) khqrIconEl.style.display = 'none';
                        } else {
                            if (khqrImgEl) khqrImgEl.style.display = 'none';
                            if (khqrIconEl) khqrIconEl.style.display = 'block';
                        }
                    }
                }
                this.updatePayOrderCalculations();
            });
        });

        document.getElementById('payOrderModalDiscount')?.addEventListener('input', () => this.updatePayOrderCalculations());
        document.getElementById('payOrderModalTendered')?.addEventListener('input', () => this.updatePayOrderCalculations());

        // Mileage Input & Next Oil Change Reminder (Requirement 2)
        const cartMileageInput = document.getElementById('cartMileageInput');
        if (cartMileageInput) {
            cartMileageInput.addEventListener('input', (e) => this.handleMileageChange(e.target.value));
        }

        // Today's Orders Search by Plate Input (Requirement 8)
        const searchOrdersPlate = document.getElementById('searchOrdersPlateInput');
        if (searchOrdersPlate) {
            searchOrdersPlate.addEventListener('input', (e) => {
                this.ordersPage = 1;
                this.ordersPageSize = 25;
                this.renderTodayOrders(e.target.value.trim(), this.currentOrderFilter || 'all');
            });
        }

        // Today's Orders Filter Buttons (All, Paid, Unpaid, Cancelled - Requirement 8)
        const orderFilterBtns = document.querySelectorAll('.orders-filter-bar button');
        orderFilterBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                orderFilterBtns.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                const filter = btn.getAttribute('data-order-filter');
                this.currentOrderFilter = filter;
                this.ordersPage = 1;
                this.ordersPageSize = 25;
                const search = document.getElementById('searchOrdersPlateInput')?.value.trim() || '';
                this.renderTodayOrders(search, filter);
            });
        });

        // Refresh Today's Orders Button
        document.getElementById('btnRefreshTodayOrders')?.addEventListener('click', () => {
            this.ordersPage = 1;
            this.ordersPageSize = 25;
            const search = document.getElementById('searchOrdersPlateInput')?.value.trim() || '';
            this.renderTodayOrders(search, this.currentOrderFilter || 'all');
        });

        // Today's Orders Pagination & Load More Controls
        document.getElementById('btnOrdersPrevPage')?.addEventListener('click', () => {
            if (this.ordersPage > 1) {
                this.ordersPage--;
                const search = document.getElementById('searchOrdersPlateInput')?.value.trim() || '';
                this.renderTodayOrders(search, this.currentOrderFilter || 'all', true);
            }
        });
        document.getElementById('btnOrdersNextPage')?.addEventListener('click', () => {
            this.ordersPage++;
            const search = document.getElementById('searchOrdersPlateInput')?.value.trim() || '';
            this.renderTodayOrders(search, this.currentOrderFilter || 'all', true);
        });
        document.getElementById('btnOrdersLoadMore')?.addEventListener('click', () => {
            this.ordersPageSize = (this.ordersPageSize || 25) + 25;
            const search = document.getElementById('searchOrdersPlateInput')?.value.trim() || '';
            this.renderTodayOrders(search, this.currentOrderFilter || 'all', true);
        });
        document.getElementById('btnOrdersShowAll')?.addEventListener('click', () => {
            this.ordersPageSize = 999999;
            this.ordersPage = 1;
            const search = document.getElementById('searchOrdersPlateInput')?.value.trim() || '';
            this.renderTodayOrders(search, this.currentOrderFilter || 'all', true);
        });

        // URL hash change listener for tab switching
        window.addEventListener('hashchange', () => {
            const h = (window.location.hash || '').replace(/^#/, '');
            if (h === 'appointments') {
                this.openAppointmentModal();
                if (window.location.hash !== '#pos') {
                    history.replaceState(null, '', '#pos');
                }
                return;
            }
            if (h && h !== this.currentView && document.getElementById(`view${h.charAt(0).toUpperCase() + h.slice(1)}`)) {
                this.switchView(h);
            }
        });

        // Refresh Worker Jobs Buttons (Requirement 13)
        document.getElementById('btnRefreshWasherJobs')?.addEventListener('click', () => this.renderWasherScreen());
        document.getElementById('btnRefreshMechanicJobs')?.addEventListener('click', () => this.renderMechanicScreen());

        // Edit Repair Notes Modal Close & Save Buttons (Requirement 3, 13)
        const modalEditNotes = document.getElementById('modalEditRepairNotes');
        const closeEditNotes = () => modalEditNotes?.classList.remove('open');
        document.getElementById('btnCloseEditNotesModal')?.addEventListener('click', closeEditNotes);
        document.getElementById('btnCancelEditNotesModal')?.addEventListener('click', closeEditNotes);
        document.getElementById('btnSaveRepairNotesModal')?.addEventListener('click', () => this.handleSaveRepairNotesModal());

        // Stock Alert Modal Close Buttons (Requirement 11)
        const modalStockAlert = document.getElementById('modalStockAlert');
        const closeStockAlert = () => modalStockAlert?.classList.remove('open');
        document.getElementById('btnCloseStockAlert')?.addEventListener('click', closeStockAlert);
        document.getElementById('btnOkStockAlert')?.addEventListener('click', closeStockAlert);

        // Pending Offline Orders Modal Close & Retry All Buttons (Requirement 12)
        const modalPending = document.getElementById('modalPendingOrders');
        const closePending = () => modalPending?.classList.remove('open');
        document.getElementById('btnClosePendingModal')?.addEventListener('click', closePending);
        document.getElementById('btnDismissPendingModal')?.addEventListener('click', closePending);
        document.getElementById('btnRetryAllPending')?.addEventListener('click', () => this.syncPendingOrdersNow());

        // Cash Drawer Audit Calculations & Save (Requirement 10)
        document.getElementById('drawerCountUsd')?.addEventListener('input', () => this.calculateDrawerVariance());
        document.getElementById('drawerCountKhr')?.addEventListener('input', () => this.calculateDrawerVariance());
        document.getElementById('btnSaveDrawerAudit')?.addEventListener('click', () => this.saveDrawerAudit());

        // Queue error retry
        document.getElementById('btnRetryQueue')?.addEventListener('click', () => this.renderJobQueue());

        // Orders retry and date filter
        document.getElementById('btnRetryOrders')?.addEventListener('click', () => this.renderTodayOrders());
        document.getElementById('ordersDateFilter')?.addEventListener('change', () => this.renderTodayOrders());

        // Oil retry, search, filter pills, auto-refresh
        document.getElementById('btnRetryOil')?.addEventListener('click', () => this.renderOilReminders());
        document.getElementById('oilSearchInput')?.addEventListener('input', () => this.renderOilReminders());
        document.querySelectorAll('#oilFilterPills button').forEach(b => {
            b.addEventListener('click', () => {
                document.querySelectorAll('#oilFilterPills button').forEach(btn => btn.classList.remove('active'));
                b.classList.add('active');
                this.currentOilFilter = b.getAttribute('data-oil-filter') || 'all';
                this.renderOilReminders();
            });
        });
        const oilAutoToggle = document.getElementById('oilAutoRefreshToggle');
        if (oilAutoToggle) {
            clearInterval(this.oilAutoRefreshTimer);
            this.oilAutoRefreshTimer = setInterval(() => {
                if (document.getElementById('oilAutoRefreshToggle')?.checked && document.getElementById('viewOil')?.style.display !== 'none') {
                    this.renderOilReminders();
                }
            }, 60000);
        }

        // Daily Close filters, buttons, pagination
        document.getElementById('closeDateFilter')?.addEventListener('change', () => this.renderDailyClose());
        document.getElementById('closeDeviceFilter')?.addEventListener('change', () => this.renderDailyClose());
        document.getElementById('btnRefreshDailyReport')?.addEventListener('click', () => this.renderDailyClose());
        document.getElementById('btnCloseDaySubmit')?.addEventListener('click', () => this.closeDaySubmit());
        document.getElementById('btnReopenDay')?.addEventListener('click', () => this.reopenDaySubmit());
        document.getElementById('btnClosePrevPage')?.addEventListener('click', () => {
            if (this.closeOrdersPage > 1) {
                this.closeOrdersPage--;
                this.renderDailyClose();
            }
        });
        document.getElementById('btnCloseNextPage')?.addEventListener('click', () => {
            this.closeOrdersPage++;
            this.renderDailyClose();
        });

        // Order Success Modal Buttons (Requirement 1: Customer Arrived button)
        document.getElementById('btnCustomerArrivedOrderSuccess')?.addEventListener('click', async () => {
            const order = this.lastCreatedOrderRecord;
            document.getElementById('modalOrderSuccess')?.classList.remove('open');
            if (order) {
                await this.handleCustomerArrived(order.id || order.order_id, order.plate_number);
                this.switchView('queue');
            }
        });
        document.getElementById('btnCloseOrderSuccessModal')?.addEventListener('click', () => {
            document.getElementById('modalOrderSuccess')?.classList.remove('open');
            this.switchView('queue');
        });
        document.getElementById('btnPrintTicketOrderSuccess')?.addEventListener('click', () => {
            document.getElementById('modalOrderSuccess')?.classList.remove('open');
            if (this.lastCreatedOrderRecord) {
                this.currentReceiptOrder = this.lastCreatedOrderRecord;
                this.renderReceipt(this.lastCreatedOrderRecord);
                const cfg = PosConfig.get();
                if (cfg.printerDirectEnabled) {
                    this.executeSilentPrint(this.lastCreatedOrderRecord);
                } else {
                    document.getElementById('modalReceipt')?.classList.add('open');
                }
            }
        });
        document.getElementById('btnPrintWasherOrderSuccess')?.addEventListener('click', () => {
            if (this.lastCreatedOrderRecord) {
                PosThermalPrinter.printWasherTicket(this.lastCreatedOrderRecord);
            }
        });

        // Choose Bay Modal Close / Cancel
        const closeChooseBay = () => document.getElementById('modalChooseBay')?.classList.remove('open');
        document.getElementById('btnCloseChooseBayModal')?.addEventListener('click', closeChooseBay);
        document.getElementById('btnCancelChooseBayModal')?.addEventListener('click', closeChooseBay);

        // Bay Override Modal Close / Cancel / Confirm
        const closeBayOverride = () => document.getElementById('modalBayOverride')?.classList.remove('open');
        document.getElementById('btnCloseBayOverrideModal')?.addEventListener('click', closeBayOverride);
        document.getElementById('btnCancelBayOverrideModal')?.addEventListener('click', closeBayOverride);
        document.getElementById('btnConfirmBayOverride')?.addEventListener('click', () => PosApp.submitBayOverride());

        // Bay Override Quick Reason Chips
        document.querySelectorAll('#modalBayOverride .btn-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                const reason = chip.getAttribute('data-reason');
                const input = document.getElementById('bayOverrideReasonInput');
                if (input && reason) {
                    input.value = reason;
                    document.querySelectorAll('#modalBayOverride .btn-chip').forEach(c => c.classList.remove('active'));
                    chip.classList.add('active');
                    input.focus();
                }
            });
        });

        // Enter Key to Submit Bay Override
        document.getElementById('bayOverrideReasonInput')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                PosApp.submitBayOverride();
            }
        });

        // Refresh Washer Screen Button
        document.getElementById('btnRefreshWasherJobs')?.addEventListener('click', async () => {
            await this.fetchBaysAndQueue();
            await this.renderWasherScreen();
        });

        // Floating Thermal Printer Alert Banner Actions (Requirement 4)
        document.getElementById('btnDismissPrinterBanner')?.addEventListener('click', () => {
            this.hidePrinterAlert();
        });
        document.getElementById('btnRetryPrinterBanner')?.addEventListener('click', () => {
            if (this.lastFailedPrintOrder) {
                this.executeSilentPrint(this.lastFailedPrintOrder);
            }
        });

        // ========================================================
        // CASHIER CONTROLS & SECURITY EVENT LISTENERS
        // ========================================================
        // 1. Shift Controls
        document.getElementById('btnConfirmStartShift')?.addEventListener('click', () => this.handleStartShiftSubmit());
        document.getElementById('menuItemEndShift')?.addEventListener('click', () => {
            document.getElementById('headerMenuDropdown').style.display = 'none';
            this.showEndShiftModal();
        });
        document.getElementById('btnCloseEndShiftModal')?.addEventListener('click', () => {
            document.getElementById('modalEndShift')?.classList.remove('open');
        });
        document.getElementById('btnCancelEndShift')?.addEventListener('click', () => {
            document.getElementById('modalEndShift')?.classList.remove('open');
        });
        document.getElementById('btnConfirmEndShift')?.addEventListener('click', () => this.handleEndShiftSubmit());

        // End Day Modal Listeners
        document.getElementById('btnCloseEndDayModal')?.addEventListener('click', () => {
            document.getElementById('modalEndDay')?.classList.remove('open');
        });
        document.getElementById('btnCancelEndDay')?.addEventListener('click', () => {
            document.getElementById('modalEndDay')?.classList.remove('open');
        });
        document.getElementById('btnConfirmEndDay')?.addEventListener('click', () => this.handleEndDaySubmit());
        document.getElementById('btnEndDayGoToEndShift')?.addEventListener('click', () => {
            document.getElementById('modalEndDay')?.classList.remove('open');
            this.showEndShiftModal('solo');
        });
        document.getElementById('btnEndDayForceEnd')?.addEventListener('click', () => {
            this.openForceEndShiftModal();
        });

        // Force-End Modal Listeners
        document.getElementById('btnCloseForceEndModal')?.addEventListener('click', () => {
            document.getElementById('modalForceEndShift')?.classList.remove('open');
        });
        document.getElementById('btnCancelForceEnd')?.addEventListener('click', () => {
            document.getElementById('modalForceEndShift')?.classList.remove('open');
        });
        document.querySelectorAll('input[name="forceEndCountOption"]').forEach(r => {
            r.addEventListener('change', (e) => {
                const inputs = document.getElementById('forceEndCountInputs');
                if (inputs) inputs.style.display = (e.target.value === 'counted') ? 'block' : 'none';
            });
        });
        document.getElementById('btnSubmitForceEnd')?.addEventListener('click', () => this.handleForceEndShiftSubmit());

        // Cashier Actions Listeners
        this.initCashierActionsListeners();

        // Shift Badge in top bar
        document.getElementById('posShiftStatusBadge')?.addEventListener('click', () => {
            if (this.shiftBadgeState === 'needs_review' && this.oldShiftNeedingReview) {
                this.showOldShiftAlert(this.oldShiftNeedingReview);
            } else if (this.shiftBadgeState === 'active') {
                this.showEndShiftModal();
            } else {
                this.showStartShiftModal();
            }
        });

        // Solo vs Handover mode in End Shift modal
        document.getElementById('endShiftModeSoloBtn')?.addEventListener('click', () => this.setEndShiftMode('solo'));
        document.getElementById('endShiftModeHandoverBtn')?.addEventListener('click', () => this.setEndShiftMode('handover'));

        // Old Shift Alert events
        document.getElementById('btnCancelOldShiftAlert')?.addEventListener('click', () => {
            document.getElementById('modalOldShiftAlert')?.classList.remove('open');
        });
        document.getElementById('btnShowManagerReviewForm')?.addEventListener('click', () => {
            const form = document.getElementById('oldShiftManagerForm');
            if (form) form.style.display = 'block';
            const btnShow = document.getElementById('btnShowManagerReviewForm');
            if (btnShow) btnShow.style.display = 'none';
            const btnSubmit = document.getElementById('btnSubmitManagerReview');
            if (btnSubmit) btnSubmit.style.display = 'inline-flex';
        });
        document.getElementById('btnSubmitManagerReview')?.addEventListener('click', () => this.handleSubmitManagerReview());

        // 2. Manager PIN Modal
        document.getElementById('btnCancelMgrPin')?.addEventListener('click', () => {
            document.getElementById('modalManagerPin')?.classList.remove('open');
            this.mgrPinInput = '';
            this.managerPinCallback = null;
        });
        document.getElementById('btnConfirmMgrPin')?.addEventListener('click', () => this.handleConfirmMgrPin());

        document.querySelectorAll('#mgrPinNumpad .pin-key[data-digit]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const digit = btn.getAttribute('data-digit');
                if (this.mgrPinInput.length < 6) {
                    this.mgrPinInput += digit;
                    this.updateMgrPinDots();
                    if (this.mgrPinInput.length === 6) {
                        setTimeout(() => this.handleConfirmMgrPin(), 120);
                    }
                }
            });
        });
        document.getElementById('btnMgrPinClear')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.mgrPinInput = '';
            this.updateMgrPinDots();
        });
        document.getElementById('btnMgrPinBackspace')?.addEventListener('click', (e) => {
            e.stopPropagation();
            if (this.mgrPinInput.length > 0) {
                this.mgrPinInput = this.mgrPinInput.slice(0, -1);
                this.updateMgrPinDots();
            }
        });

        // 3. Stock Override via Manager PIN
        document.getElementById('btnStockOverrideMgr')?.addEventListener('click', () => {
            document.getElementById('modalStockAlert')?.classList.remove('open');
            const prod = this.pendingStockOverrideProd;
            if (!prod) return;
            this.requestManagerPin(
                "Stock Override",
                `Manager PIN authorization required to add zero-stock item: ${prod.name_en}`,
                (mgr) => {
                    this.addOverrideProductToCart(prod, mgr);
                }
            );
        });

        // 4. Spot Audit
        document.getElementById('menuItemSpotAudit')?.addEventListener('click', () => {
            document.getElementById('headerMenuDropdown').style.display = 'none';
            this.showSpotAuditOverlay();
        });
        document.getElementById('btnCancelSpotAudit')?.addEventListener('click', () => {
            document.getElementById('overlaySpotAudit').style.display = 'none';
        });
        document.getElementById('btnSubmitSpotAudit')?.addEventListener('click', () => this.handleSpotAuditSubmit());

        // 5. Slip Photo Capture in Payment Modal
        this.setupSlipPhotoHandlers();

        // 6. Wait Time & Long Wait Cart Banner & Appointment Modal Listeners
        const closeLongWait = () => {
            document.getElementById('modalLongWaitWarning')?.classList.remove('open');
            this._dismissedOver45Key = this.getCartFingerprint();
        };
        document.getElementById('btnCloseLongWaitModal')?.addEventListener('click', closeLongWait);
        document.getElementById('btnContinueAnyway')?.addEventListener('click', closeLongWait);

        // Long Wait Cart Banner (Proposal 2)
        document.getElementById('btnDismissLongWaitBanner')?.addEventListener('click', () => this.dismissLongWaitBanner());
        const openApptBooking = () => {
            this.dismissLongWaitBanner();
            document.getElementById('modalLongWaitWarning')?.classList.remove('open');
            this.openAppointmentModal();
            this.toggleModalApptBookingForm(true);
            const firstSvc = this.cart.find(it => it.type === 'service');
            if (firstSvc) {
                const sel = document.getElementById('modalApptService');
                if (sel) sel.value = firstSvc.service_id || firstSvc.id;
            }
            if (this.currentCustomer?.plate) {
                const pIn = document.getElementById('modalApptPlate');
                if (pIn) pIn.value = this.currentCustomer.plate;
            }
            if (this.currentCustomer?.name) {
                const nIn = document.getElementById('modalApptCustName');
                if (nIn) nIn.value = this.currentCustomer.name;
            }
            if (this.currentCustomer?.phone) {
                const phIn = document.getElementById('modalApptCustPhone');
                if (phIn) phIn.value = this.currentCustomer.phone;
            }
        };
        document.getElementById('btnOfferBookAppointment')?.addEventListener('click', openApptBooking);
        document.getElementById('btnCartBookAppointment')?.addEventListener('click', openApptBooking);

        // Stale Orders Review Modal Listeners (Proposal 4)
        document.getElementById('btnOpenStaleOrdersModal')?.addEventListener('click', () => this.openStaleOrdersModal());
        const closeStaleModal = () => document.getElementById('modalStaleOrdersReview')?.classList.remove('open');
        document.getElementById('btnCloseStaleOrdersModal')?.addEventListener('click', closeStaleModal);
        document.getElementById('btnDoneStaleOrdersModal')?.addEventListener('click', closeStaleModal);

        // 7. Appointments View Event Handlers
        document.getElementById('apptBookingDate')?.addEventListener('change', () => this.loadAppointmentSlots());
        document.getElementById('apptServiceSelect')?.addEventListener('change', () => this.loadAppointmentSlots());
        document.getElementById('formBookAppt')?.addEventListener('submit', (e) => this.handleSaveAppointment(e));
        document.getElementById('btnSaveAppt')?.addEventListener('click', (e) => this.handleSaveAppointment(e));
        document.getElementById('apptViewDate')?.addEventListener('change', async () => {
            const val = document.getElementById('apptViewDate')?.value;
            const todayStr = new Date().toISOString().split('T')[0];
            const tomorrow = new Date();
            tomorrow.setDate(tomorrow.getDate() + 1);
            const tomorrowStr = tomorrow.toISOString().split('T')[0];
            const btnToday = document.getElementById('btnApptQuickToday');
            const btnTomorrow = document.getElementById('btnApptQuickTomorrow');
            if (val === todayStr) {
                btnToday?.classList.add('active');
                btnTomorrow?.classList.remove('active');
            } else if (val === tomorrowStr) {
                btnTomorrow?.classList.add('active');
                btnToday?.classList.remove('active');
            } else {
                btnToday?.classList.remove('active');
                btnTomorrow?.classList.remove('active');
            }
            await this.loadAppointmentsList();
        });
        document.getElementById('btnRefreshAppointments')?.addEventListener('click', async () => {
            await this.loadAppointmentsList();
            await this.loadAppointmentSlots();
        });

        // 8. Vehicle Profile Auto-Lookup on Customer Search / Plate Input
        const custSearchInput = document.getElementById('custSearchInput');
        if (custSearchInput) {
            custSearchInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    const q = (custSearchInput.value || '').trim();
                    if (q.length >= 2) {
                        this.loadVehicleProfile(q);
                    }
                }
            });
        }

        // 9. Cart Price Change Modal Listeners (Requirement 2)
        document.getElementById('btnClosePriceChangeModal')?.addEventListener('click', () => this.handleRejectPriceChange());
        document.getElementById('btnKeepOldPrice')?.addEventListener('click', () => this.handleRejectPriceChange());
        document.getElementById('btnUseNewPrice')?.addEventListener('click', () => this.handleAcceptPriceChange());

        // 10. Message Permission Toggle in Add Customer Modal (Requirement 4)
        const lblMsgYes = document.getElementById('lblMsgConsentYes');
        const lblMsgNo = document.getElementById('lblMsgConsentNo');
        const radMsgYes = document.getElementById('msgConsentYes');
        const radMsgNo = document.getElementById('msgConsentNo');

        const setConsent = (isYes) => {
            if (radMsgYes) radMsgYes.checked = isYes;
            if (radMsgNo) radMsgNo.checked = !isYes;
            lblMsgYes?.classList.toggle('active', isYes);
            lblMsgNo?.classList.toggle('active', !isYes);
        };

        lblMsgYes?.addEventListener('click', (e) => {
            e.preventDefault();
            setConsent(true);
        });
        lblMsgNo?.addEventListener('click', (e) => {
            e.preventDefault();
            setConsent(false);
        });

        // 11. Loyalty Reward Prompt Action Buttons (Requirement 3)
        document.getElementById('btnGiveLoyaltyReward')?.addEventListener('click', () => this.handleGiveLoyaltyReward());
        document.getElementById('btnSkipLoyaltyReward')?.addEventListener('click', () => this.handleSkipLoyaltyReward());

        // 12. Upsell Modal Listeners (Requirement 2: Friendly, non-blocking window with Accept and Not now)
        document.getElementById('btnAcceptUpsell')?.addEventListener('click', () => this.handleAcceptUpsell());
        document.getElementById('btnDeclineUpsell')?.addEventListener('click', () => this.handleDeclineUpsell());
        document.getElementById('btnCloseUpsellModal')?.addEventListener('click', () => this.handleDeclineUpsell());
    }

    /**
     * Online / Offline Network Monitor & Periodic Auto-Sync
     */
    static setupNetworkMonitor() {
        // Continuous Offline Banner Monitor (Requirement 3: Lost connection for >60s)
        setInterval(() => {
            this.updateOfflineManualBanner();
        }, 2000);

        window.addEventListener('online', () => {
            this.setOnlineStatus(true);
            this.handleBaysOnline();
            this.checkConnectionHealth();
            this.syncPendingOrdersNow();
            this.refreshCatalogSilently(false);
            this.fetchBaysAndQueue();
        });

        window.addEventListener('offline', () => {
            this.setOnlineStatus(false);
            this.handleBaysOffline();
        });

        // Periodic ping to back office every 20 seconds
        this.pingInterval = setInterval(() => {
            this.checkConnectionHealth();
        }, 20000);

        // Background offline sync retry every 30 seconds
        this.syncInterval = setInterval(() => {
            if (this.isOnline) {
                this.syncPendingOrdersNow();
            }
        }, 30000);

        // Automatic background catalog & price refresh every 75 seconds (1.25 minutes) without interrupting cashier
        this.catalogInterval = setInterval(() => {
            if (this.currentUser) {
                this.refreshCatalogSilently(false);
            }
        }, 75000);

        // Automatic Shop Floor polling every 3.5 seconds (Requirement 5)
        this.baysPollingInterval = setInterval(() => {
            if (this.currentUser) {
                this.pollShopFloorData();
            }
        }, 3500);
    }

    /**
     * Silent Background / Manual Catalog Refresh
     * Updates services, prices, products, and stock from back office
     * without interrupting the cashier or modifying open order prices.
     */
    static async refreshCatalogSilently(isManual = false) {
        const icon = document.getElementById('syncCatalogIcon');
        if (isManual && icon) {
            icon.classList.add('fa-spin');
        }

        try {
            const data = await PosApi.syncCatalog();
            if (data && data.success) {
                this.setOnlineStatus(true);
                PosStorage.setItem('carwash_pos_has_connected', 'true');
                if (data.system_revision?.hash) {
                    this.lastSystemRevision = data.system_revision.hash;
                }

                // Cache logo and KHQR as offline data URIs
                await this.cacheSettingsAssets(data.settings || data.shop || {});

                // Apply shop logo and branding
                this.applyShopBranding();

                // Re-render categories and catalog cards with new prices/products/stock
                this.renderCategories();
                this.renderCatalog();
                this.populateCrewDropdowns();

                // Background sync and cache product pictures (Requirement 4)
                if (data.products) {
                    this.syncProductImagesSilently(data.products).catch(e => console.warn('Product image sync err:', e));
                }

                // Update timestamp display
                this.updateCatalogSyncStatus(true);

                // Background sync customers list only if staff has customer access
                if (typeof PosStorage !== 'undefined' && PosStorage.getSessionToken() && this.canAccessCustomerList()) {
                    PosApi.syncCustomers().catch(() => { });
                }
            } else {
                this.setOnlineStatus(false);
                this.updateCatalogSyncStatus(false);
                this.applyShopBranding();
            }
        } catch (err) {
            if (err.code === 'DEVICE_BLOCKED' || err.code === 'UNAPPROVED_DEVICE' || err.code === 'DEVICE_KEY_REQUIRED') {
                this.handleDeviceUnauthorized(err.code, err.message);
                return;
            }
            console.warn('Background catalog sync failed (server unreachable):', err);
            this.setOnlineStatus(false);
            this.updateCatalogSyncStatus(false);
            this.applyShopBranding();
        } finally {
            if (icon) {
                setTimeout(() => icon.classList.remove('fa-spin'), 350);
            }
        }
    }

    /**
     * Updates the "Last updated" time or "Offline" status in top bar
     * and shows stale price warning banner if offline.
     */
    static updateCatalogSyncStatus(isOnlineState = null) {
        if (isOnlineState !== null) {
            this.isOnline = isOnlineState;
        }

        const indicator = document.getElementById('catalogSyncIndicator');
        const dot = document.getElementById('catalogSyncDot');
        const text = document.getElementById('catalogLastUpdatedText');
        const notice = document.getElementById('stalePriceNotice');
        const noticeTime = document.getElementById('stalePriceTime');

        const updatedAt = PosStorage.getCatalogUpdatedAt();
        let formattedTime = 'Never';

        if (updatedAt) {
            try {
                const date = new Date(updatedAt);
                if (!isNaN(date.getTime())) {
                    formattedTime = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                } else {
                    formattedTime = updatedAt;
                }
            } catch (e) {
                formattedTime = updatedAt;
            }
        }

        const lang = I18nManager.getLang();
        const prefix = lang === 'km' ? 'ធ្វើបច្ចុប្បន្នភាពចុងក្រោយ: ' : 'Last updated: ';
        const offlineText = lang === 'km' ? 'ដាច់បណ្តាញ' : 'Offline';

        if (this.isOnline) {
            if (dot) dot.className = 'sync-dot';
            if (indicator) {
                indicator.className = 'catalog-sync-indicator';
                indicator.title = `${prefix}${formattedTime}`;
            }
            if (text) {
                text.innerHTML = `<span class="sync-time">${formattedTime}</span>`;
            }
            const wrap = document.getElementById('catalogSyncWrap');
            if (wrap) wrap.title = `${prefix}${formattedTime}`;
            if (notice) notice.style.display = 'none';
        } else {
            if (dot) dot.className = 'sync-dot offline';
            if (indicator) {
                indicator.className = 'catalog-sync-indicator offline';
                indicator.title = `${prefix}${offlineText}`;
            }
            if (text) {
                text.innerHTML = `<span class="sync-time">${offlineText}</span>`;
            }
            const wrap = document.getElementById('catalogSyncWrap');
            if (wrap) wrap.title = offlineText;
            if (notice) {
                notice.style.display = 'flex';
                if (noticeTime) noticeTime.textContent = formattedTime;
            }
        }
    }

    static async checkConnectionHealth() {
        try {
            const res = await PosApi.testConnection();
            if (res.success) {
                this.isDeviceAuthorized = true;
                this.hideDeviceLockedModal();
                this.setOnlineStatus(true);
                PosStorage.setItem('carwash_pos_has_connected', 'true');
                // Refresh catalog, prices, and shop branding from back office
                await this.refreshCatalogSilently(false);
            } else {
                const errCode = res.code || res.data?.error;
                if (res.status === 403 || res.status === 401 || ['DEVICE_BLOCKED', 'UNAPPROVED_DEVICE', 'DEVICE_KEY_REQUIRED'].includes(errCode)) {
                    this.handleDeviceUnauthorized(errCode || 'DEVICE_BLOCKED', res.error);
                } else {
                    this.setOnlineStatus(false);
                }
            }
        } catch (e) {
            if (e.code === 'DEVICE_BLOCKED' || e.code === 'UNAPPROVED_DEVICE' || e.code === 'DEVICE_KEY_REQUIRED') {
                this.handleDeviceUnauthorized(e.code, e.message);
            } else {
                this.setOnlineStatus(false);
            }
        }
    }

    static setOnlineStatus(online) {
        this.isOnline = online;
        const pill = document.getElementById('networkPill');
        const text = document.getElementById('networkText');
        if (pill && text) {
            if (online) {
                pill.className = 'status-pill online';
                text.textContent = I18nManager.t('online');
            } else {
                pill.className = 'status-pill offline';
                text.textContent = I18nManager.t('offline');
            }
        }
        this.updateCatalogSyncStatus(online);
        this.updateOfflineManualBanner();
        if (online) {
            this.handleBaysOnline();
        } else {
            this.handleBaysOffline();
        }
    }

    static updatePendingSyncBadge() {
        const queue = PosStorage.getPendingOrders();
        const badge = document.getElementById('syncBadge');
        const count = document.getElementById('pendingCount');
        if (!badge || !count) return;

        if (queue.length > 0) {
            badge.classList.remove('synced');
            count.textContent = queue.length;
        } else {
            badge.classList.add('synced');
            count.textContent = '0';
        }
    }

    /**
     * Check active staff session
     */
    static async checkSession() {
        let user = PosStorage.getUser();
        let token = PosStorage.getSessionToken();

        // Check if server has an active Back Office web session (e.g. from Back Office login redirect)
        // If web session is available, bridge it to keep Back Office and POS in sync
        try {
            const res = await PosApi.getWebSession();
            if (res && res.success && res.session_token && res.user) {
                token = res.session_token;
                user = res.user;
                PosStorage.setSessionToken(token);
                PosStorage.setUser(user);
                this.isDeviceAuthorized = true;
                this.hideDeviceLockedModal();
                try { localStorage.setItem('carwash_pos_has_connected', 'true'); } catch (e) { }
                if (res.device) {
                    PosConfig.save({
                        deviceUid: res.device.device_uid || 'POS-TERMINAL-01',
                        deviceName: res.device.device_name || 'Counter Terminal'
                    });
                }
                this.isViewOnly = !!res.is_view_only;
                if (res.settings || res.shop) {
                    const merged = { ...(res.settings || {}), ...(res.shop || {}) };
                    PosStorage.setSettings(merged);
                    if (res.exchange_rate) {
                        PosConfig.save({ exchangeRate: parseInt(res.exchange_rate) });
                    }
                    this.applyShopBranding();
                    this.updateTestModeQuickAccounts();
                }
            }
        } catch (e) {
            if (e.code === 'DAY_CLOSED') {
                this.showAlert('loginAlert', e.message || 'Today is closed. Sales will open again tomorrow.', 'danger');
                this.redirectToLogin('day_closed');
                return;
            }
            // Check if server rejected terminal authorization
            if (e.code === 'DEVICE_BLOCKED' || e.code === 'UNAPPROVED_DEVICE' || e.code === 'DEVICE_KEY_REQUIRED') {
                this.handleDeviceUnauthorized(e.code, e.message);
                return;
            }
            // Not authenticated in web session (e.g. NO_WEB_SESSION) or offline;
            // fall back to existing local storage session if valid
        }

        if (user && token) {
            this.currentUser = user;
            this.renderLoggedInState();
            // Automatically update catalog & prices in background without interrupting
            this.refreshCatalogSilently(false);
            // Retry pending offline orders automatically
            this.syncPendingOrdersNow();
        } else {
            this.redirectToLogin();
        }
    }

    /**
     * Redirect to unified Back Office login portal
     */
    static redirectToLogin(reason = '') {
        PosStorage.clearUser();
        this.currentUser = null;
        const base = PosConfig.getDefaultBackofficeUrl() || '..';
        let url = `${base}/index.php?view=login`;
        if (reason) {
            url += `&msg=${encodeURIComponent(reason)}`;
        }
        window.location.replace(url);
    }

    /**
     * Requirement 1: 6-Digit PIN Event Binding & Keyboard Handling
     */
    static bindPinEvents() {
        const pinPad = document.getElementById('pinPadGrid');
        if (pinPad) {
            pinPad.addEventListener('click', (e) => {
                const btn = e.target.closest('.pin-pad-btn');
                if (!btn) return;
                const key = btn.getAttribute('data-key');
                if (key) {
                    this.handlePinInput(key);
                }
            });
        }

        const pinDotsDisplay = document.getElementById('pinDotsDisplay');
        const pinHiddenInput = document.getElementById('loginPin');
        if (pinDotsDisplay && pinHiddenInput) {
            pinDotsDisplay.addEventListener('click', () => {
                pinHiddenInput.focus();
            });
            pinHiddenInput.addEventListener('input', (e) => {
                const val = e.target.value.replace(/\D/g, '').substring(0, 6);
                this.currentPin = val;
                this.updatePinDots();
                if (this.currentPin.length === 6) {
                    setTimeout(() => {
                        if (this.currentPin.length === 6) {
                            this.handleLogin();
                        }
                    }, 120);
                }
            });
        }

        // Global keyboard handling for PIN
        window.addEventListener('keydown', (e) => {
            const loginView = document.getElementById('viewLogin');
            if (!loginView || loginView.style.display === 'none') return;

            // When user is typing inside username input
            if (document.activeElement && document.activeElement.id === 'loginUsername') {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (pinHiddenInput) pinHiddenInput.focus();
                }
                return;
            }

            if (/^[0-9]$/.test(e.key)) {
                e.preventDefault();
                this.handlePinInput(e.key);
            } else if (e.key === 'Backspace') {
                e.preventDefault();
                this.handlePinInput('backspace');
            } else if (e.key === 'Escape' || e.key.toLowerCase() === 'c') {
                e.preventDefault();
                this.handlePinInput('clear');
            } else if (e.key === 'Enter') {
                e.preventDefault();
                this.handleLogin();
            }
        });
    }

    static handlePinInput(key) {
        if (this.lockSecondsRemaining > 0) return;

        if (key === 'clear') {
            this.currentPin = '';
            this.updatePinDots();
            return;
        }

        if (key === 'backspace') {
            this.currentPin = this.currentPin.slice(0, -1);
            this.updatePinDots();
            return;
        }

        if (/^[0-9]$/.test(key)) {
            if (this.currentPin.length < 6) {
                this.currentPin += key;
                this.updatePinDots();
                if (this.currentPin.length === 6) {
                    setTimeout(() => {
                        if (this.currentPin.length === 6) {
                            this.handleLogin();
                        }
                    }, 120);
                }
            }
        }
    }

    static updatePinDots() {
        const dots = document.querySelectorAll('#pinDotsDisplay .pin-dot');
        dots.forEach((dot, idx) => {
            dot.classList.toggle('filled', idx < this.currentPin.length);
        });

        const badge = document.getElementById('pinCountBadge');
        if (badge) {
            badge.textContent = `${this.currentPin.length} / 6`;
        }

        const hiddenInp = document.getElementById('loginPin');
        if (hiddenInp && hiddenInp.value !== this.currentPin) {
            hiddenInp.value = this.currentPin;
        }
    }

    static shakePinDots() {
        const display = document.getElementById('pinDotsDisplay');
        if (!display) return;
        display.classList.remove('shake');
        void display.offsetWidth; // trigger reflow
        display.classList.add('shake');
        setTimeout(() => {
            display.classList.remove('shake');
        }, 500);
    }

    /**
     * Requirement 1 & 2: Quick Fill Sample Credentials
     */
    static fillCredentials(username, pin) {
        const uInp = document.getElementById('loginUsername');
        if (uInp) uInp.value = username;

        this.currentPin = String(pin || '').trim();
        this.updatePinDots();
        this.clearAlert('loginAlert');

        setTimeout(() => {
            this.handleLogin();
        }, 120);
    }

    /**
     * Requirement 1: Handle Staff Login with 6-Digit PIN & Lockout Countdown
     */
    static async handleLogin() {
        if (this.lockSecondsRemaining > 0) return;

        const username = document.getElementById('loginUsername').value.trim();
        const pin = this.currentPin || document.getElementById('loginPin')?.value.trim() || '';
        const submitBtn = document.getElementById('btnLoginSubmit');

        if (!username) {
            this.showAlert('loginAlert', I18nManager.t('username') + ' required', 'danger');
            document.getElementById('loginUsername')?.focus();
            return;
        }

        if (!pin || pin.length !== 6) {
            this.showAlert('loginAlert', I18nManager.t('pinPlaceholder') || 'Please enter a 6-digit PIN', 'danger');
            this.shakePinDots();
            return;
        }

        submitBtn.disabled = true;
        submitBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${I18nManager.t('loggingIn')}`;
        this.clearAlert('loginAlert');

        try {
            const response = await PosApi.staffLogin(username, pin);
            if (response.success && response.user) {
                // Clear any active lock timers
                if (this.lockTimerInterval) {
                    clearInterval(this.lockTimerInterval);
                    this.lockTimerInterval = null;
                }
                this.lockSecondsRemaining = 0;
                const lockBanner = document.getElementById('loginLockBanner');
                if (lockBanner) lockBanner.style.display = 'none';
                const keypad = document.getElementById('pinPadGrid');
                if (keypad) keypad.classList.remove('disabled');

                this.currentPin = '';
                this.updatePinDots();

                this.currentUser = response.user;
                this.isViewOnly = !!response.is_view_only;
                PosStorage.setUser(response.user);
                if (response.session_token) {
                    PosStorage.setSessionToken(response.session_token);
                }

                // Cache settings immediately if returned on login
                if (response.settings || response.shop) {
                    const merged = { ...(response.settings || {}), ...(response.shop || {}) };
                    PosStorage.setSettings(merged);
                    if (response.exchange_rate) {
                        PosConfig.save({ exchangeRate: parseInt(response.exchange_rate) });
                    }
                    this.applyShopBranding();
                    this.updateTestModeQuickAccounts();
                }

                this.lastActivityTime = Date.now();

                // Update services, prices, products automatically every time staff logs in
                await this.refreshCatalogSilently(false);
                if (this.canAccessCustomerList()) {
                    await PosApi.syncCustomers().catch(() => { });
                }

                this.renderLoggedInState();

                // Retry any pending offline orders queued on device
                this.syncPendingOrdersNow();
            } else {
                this.currentPin = '';
                this.updatePinDots();
                this.shakePinDots();
                this.showAlert('loginAlert', response.message || I18nManager.t('loginFailed'), 'danger');
            }
        } catch (err) {
            this.currentPin = '';
            this.updatePinDots();
            this.shakePinDots();

            const errData = err.data || {};
            const errCode = err.code || errData.error || '';

            if (errCode === 'ACCOUNT_LOCKED' || err.status === 423) {
                const remaining = parseInt(errData.remaining_minutes) || 10;
                this.startLockCountdown(remaining);
            } else if (errCode === 'INVALID_PIN') {
                const attempts = errData.remaining_attempts;
                const msg = (attempts !== undefined && attempts !== null)
                    ? (I18nManager.getLang() === 'km'
                        ? `លេខកូដ PIN មិនត្រឹមត្រូវ។ នៅសល់ ${attempts} លើកទៀតមុននឹងចាក់សោរ។`
                        : `Incorrect PIN. ${attempts} attempt${attempts === 1 ? '' : 's'} remaining before account lockout.`)
                    : (errData.message || err.message);
                this.showAlert('loginAlert', msg, 'danger');
            } else if (errCode === 'DEMO_DISABLED') {
                const msg = (I18nManager.getLang() === 'km')
                    ? 'គណនីសាកល្បងត្រូវបានបិទ ពីព្រោះ Test Mode ត្រូវបានបិទនៅក្នុង Back Office។'
                    : 'Sample account login is disabled because Test Mode is OFF in Back Office.';
                this.showAlert('loginAlert', msg, 'danger');
            } else {
                const msg = err.isOffline
                    ? 'Back Office is currently unreachable. Check connection settings.'
                    : (errData.message || err.message || I18nManager.t('loginFailed'));
                this.showAlert('loginAlert', msg, 'danger');
            }
        } finally {
            submitBtn.disabled = false;
            submitBtn.innerHTML = `<i class="fa-solid fa-arrow-right-to-bracket"></i> <span data-i18n="loginBtn">${I18nManager.t('loginBtn')}</span>`;
        }
    }

    /**
     * Requirement 1: Countdown Timer after Lock Message from Back Office
     */
    static startLockCountdown(minutes) {
        this.lockSecondsRemaining = Math.max(1, parseInt(minutes) || 10) * 60;

        const banner = document.getElementById('loginLockBanner');
        const alertEl = document.getElementById('loginAlert');
        const keypad = document.getElementById('pinPadGrid');
        const submitBtn = document.getElementById('btnLoginSubmit');

        if (alertEl) alertEl.style.display = 'none';
        if (banner) banner.style.display = 'block';
        if (keypad) keypad.classList.add('disabled');
        if (submitBtn) submitBtn.disabled = true;

        if (this.lockTimerInterval) clearInterval(this.lockTimerInterval);

        const updateDisplay = () => {
            const m = Math.floor(this.lockSecondsRemaining / 60);
            const s = this.lockSecondsRemaining % 60;
            const mmss = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;

            const timerEl = document.getElementById('lockCountdownTimer');
            if (timerEl) timerEl.textContent = mmss;

            const textEl = document.getElementById('lockMinutesText');
            if (textEl) {
                const isKm = (I18nManager.getLang() === 'km');
                if (m > 0) {
                    textEl.textContent = isKm
                        ? `សូមរង់ចាំ ${m} នាទី ${s > 0 ? s + ' វិនាទី ' : ''}ទៀត`
                        : `Please wait ${m} minute(s) ${s > 0 ? s + 's ' : ''}before retrying`;
                } else {
                    textEl.textContent = isKm
                        ? `សូមរង់ចាំ ${s} វិនាទីទៀត`
                        : `Please wait ${s} second(s) before retrying`;
                }
            }
        };

        updateDisplay();

        this.lockTimerInterval = setInterval(() => {
            this.lockSecondsRemaining--;
            if (this.lockSecondsRemaining <= 0) {
                clearInterval(this.lockTimerInterval);
                this.lockSecondsRemaining = 0;
                if (banner) banner.style.display = 'none';
                if (keypad) keypad.classList.remove('disabled');
                if (submitBtn) submitBtn.disabled = false;

                const expireMsg = (I18nManager.getLang() === 'km')
                    ? 'ការចាក់សោរបានផុតកំណត់ហើយ។ លោកអ្នកអាចបញ្ចូលលេខកូដ PIN ម្តងទៀតបាន។'
                    : 'Account lock expired. You may now enter your PIN.';
                this.showAlert('loginAlert', expireMsg, 'info');
            } else {
                updateDisplay();
            }
        }, 1000);
    }

    /**
     * Requirement 2: Toggle Quick Sample-Account Buttons (Only when Test Mode is ON)
     */
    static updateTestModeQuickAccounts() {
        const settings = PosStorage.getSettings();
        const isTestMode = (settings?.demo_mode == '1' || settings?.demo_mode == 1 || settings?.demo_mode === true);
        const hints = document.getElementById('quickLoginHints');
        if (hints) {
            hints.style.display = isTestMode ? 'flex' : 'none';
        }
    }

    /**
     * Requirement 3: Auto-logout Idle Timer Activity Monitor & Settings
     */
    static setupIdleTimer() {
        const resetActivity = () => {
            this.lastActivityTime = Date.now();
        };

        const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click'];
        let throttleTimeout = null;
        const throttledReset = () => {
            if (!throttleTimeout) {
                resetActivity();
                throttleTimeout = setTimeout(() => {
                    throttleTimeout = null;
                }, 1000);
            }
        };

        events.forEach(ev => {
            window.addEventListener(ev, throttledReset, { passive: true });
        });

        if (this.idleTimerInterval) clearInterval(this.idleTimerInterval);
        this.idleTimerInterval = setInterval(() => {
            this.checkIdleTimeout();
        }, 5000);
    }

    static checkIdleTimeout() {
        if (!this.currentUser) return;
        const cfg = PosConfig.get();
        const timeoutMins = parseInt(cfg.idleTimeoutMinutes);
        if (isNaN(timeoutMins) || timeoutMins <= 0) return; // 0 = disabled

        const elapsedMs = Date.now() - this.lastActivityTime;
        if (elapsedMs >= timeoutMins * 60 * 1000) {
            this.handleIdleTimeout();
        }
    }

    static handleIdleTimeout() {
        const lastUser = this.currentUser?.username || '';
        this.handleLogout(true);

        if (lastUser) {
            const userInp = document.getElementById('loginUsername');
            if (userInp) userInp.value = lastUser;
        }

        const msg = (I18nManager.getLang() === 'km')
            ? 'បានចាកចេញដោយស្វ័យប្រវត្តដោយសារគ្មានសកម្មភាព។ សូមបញ្ចូល PIN ឡើងវិញ។'
            : 'Session logged out due to inactivity. Please enter your PIN to continue.';
        this.showAlert('loginAlert', msg, 'warning');

        setTimeout(() => {
            document.getElementById('loginPin')?.focus();
        }, 200);
    }

    static async handleLogout(isIdle = false) {
        try {
            await PosApi.staffLogout();
        } catch (e) { }
        this.redirectToLogin(isIdle ? 'idle_timeout' : 'logged_out');
    }

    /**
     * Handle 401 SESSION_INVALID: clear user & redirect to unified login portal
     */
    static handleSessionInvalid(message = null) {
        this.redirectToLogin('session_invalid');
    }

    /**
     * Handle Device Authorization Revocation / Unapproved / Missing Key
     * Displays non-dismissible device locked overlay and locks checkout
     */
    static handleDeviceUnauthorized(code = 'DEVICE_BLOCKED', message = '') {
        this.isDeviceAuthorized = false;
        this.lastDeviceErrorCode = code;
        this.setOnlineStatus(false);

        const lang = (typeof I18nManager !== 'undefined') ? I18nManager.getLang() : 'km';
        let title = (lang === 'km') ? 'ស្ថានីយមិនទាន់ទទួលបានការអនុញ្ញាត' : 'Terminal Not Authorized';
        let desc = '';

        if (code === 'DEVICE_BLOCKED') {
            desc = (lang === 'km')
                ? 'ឧបករណ៍ POS នេះត្រូវបានបិទដំណើរការ ឬលុបចេញពីប្រព័ន្ធ Back Office ដោយម្ចាស់ហាង។ សូមភ្ជាប់ Device Key ត្រឹមត្រូវដើម្បីបន្តការលក់។'
                : 'This POS terminal has been deactivated or deleted in the Back Office. Please configure an authorized Device Key to resume operations.';
        } else if (code === 'DEVICE_KEY_REQUIRED') {
            desc = (lang === 'km')
                ? 'ស្ថានីយ POS នេះត្រូវការ Device Key ដើម្បីតភ្ជាប់ជាមួយ Back Office។ សូមបញ្ចូល Key នៅក្នុងការកំណត់។'
                : 'A valid Device Key is required to communicate with the Back Office. Please configure it in Settings.';
        } else {
            // UNAPPROVED_DEVICE or other
            desc = (lang === 'km')
                ? 'Device Key នេះមិនត្រឹមត្រូវ ឬមិនទាន់បានចុះឈ្មោះក្នុងប្រព័ន្ធ។ សូមចុះឈ្មោះក្នុង Back Office រួចភ្ជាប់ឡើងវិញ។'
                : 'This Device Key is invalid or not registered in the Back Office. Please authorize this device in Back Office.';
        }

        const modal = document.getElementById('modalDeviceLocked');
        const titleEl = document.getElementById('deviceLockedTitle');
        const descEl = document.getElementById('deviceLockedDesc');
        const codeEl = document.getElementById('deviceLockedCode');
        const banner = document.getElementById('posDeviceLockedBanner');
        const bannerText = document.getElementById('posDeviceLockedBannerText');

        if (titleEl) titleEl.textContent = title;
        if (descEl) descEl.textContent = desc;
        if (codeEl) codeEl.textContent = `STATUS: ${code}`;
        if (bannerText) bannerText.textContent = `${title}: ${desc}`;

        if (banner) banner.style.display = 'flex';
        if (modal) modal.classList.add('open');

        // Close payment modal if currently open
        document.getElementById('modalPayment')?.classList.remove('open');

        // Lock checkout button
        const btnProcess = document.getElementById('btnProcessPayment');
        if (btnProcess) {
            btnProcess.classList.add('disabled');
            btnProcess.title = desc;
        }
    }

    /**
     * Clear Device Locked Overlay when a valid key is verified
     */
    static hideDeviceLockedModal() {
        this.isDeviceAuthorized = true;
        this.lastDeviceErrorCode = null;

        const modal = document.getElementById('modalDeviceLocked');
        if (modal) modal.classList.remove('open');

        const banner = document.getElementById('posDeviceLockedBanner');
        if (banner) banner.style.display = 'none';

        const btnProcess = document.getElementById('btnProcessPayment');
        if (btnProcess) {
            btnProcess.classList.remove('disabled');
            btnProcess.title = '';
        }
    }

    /**
     * Requirement 3: Localized Role Display for Header User Pill
     */
    static getLocalizedRole(role) {
        const lang = I18nManager.getLang();
        const r = (role || '').toLowerCase();
        if (lang === 'km') {
            if (r === 'cashier') return 'អ្នកគិតលុយ';
            if (r === 'washer') return 'អ្នកលាងរថយន្ត';
            if (r === 'mechanic' || r === 'technical') return 'មេកានិច';
            if (r === 'owner') return 'ម្ចាស់';
            if (r === 'admin' || r === 'system_admin') return 'រដ្ឋបាលប្រព័ន្ធ';
            if (r === 'manager') return 'អ្នកគ្រប់គ្រង';
            if (r === 'wash_supervisor' || r === 'supervisor') return 'មេការលាងរថយន្ត';
            if (r === 'crm') return 'ទំនាក់ទំនងអតិថិជន';
            if (r === 'stock_control') return 'គ្រប់គ្រងស្តុក';
            return role || 'បុគ្គលិក';
        } else {
            if (r === 'cashier') return 'Cashier';
            if (r === 'washer') return 'Washer';
            if (r === 'mechanic' || r === 'technical') return 'Mechanic';
            if (r === 'owner') return 'Owner';
            if (r === 'admin' || r === 'system_admin') return 'System Admin';
            if (r === 'manager') return 'Manager';
            if (r === 'wash_supervisor' || r === 'supervisor') return 'Wash Supervisor';
            if (r === 'crm') return 'CRM Specialist';
            if (r === 'stock_control') return 'Stock Control';
            return role ? (role.charAt(0).toUpperCase() + role.slice(1)) : 'Staff';
        }
    }

    /**
     * Requirement 3: Show Logged-in Name and Role at Top
     */
    static updateUserHeaderInfo() {
        if (!this.currentUser) return;
        const roleKey = String(this.currentUser.role || '').toLowerCase();
        const isWasher = roleKey === 'washer';
        const isTechnician = ['mechanic', 'technical', 'technician'].includes(roleKey);
        const cashierActionsButton = document.getElementById('btnOpenCashierActions');
        if (cashierActionsButton) cashierActionsButton.style.display = (isWasher || isTechnician) ? 'none' : 'inline-flex';
        const roleName = this.currentUser.role_name_km && I18nManager.getLang() === 'km'
            ? this.currentUser.role_name_km
            : (this.currentUser.role_name_en && I18nManager.getLang() === 'en'
                ? this.currentUser.role_name_en
                : this.getLocalizedRole(this.currentUser.role));

        const rawName = this.currentUser.full_name || this.currentUser.username || 'Cashier';
        const cleanName = rawName.replace(/\s*\([^)]*\)/g, '').trim() || rawName;

        const userFullNameEl = document.getElementById('userFullName');
        const userRoleBadgeEl = document.getElementById('userRoleBadge');
        if (userFullNameEl) userFullNameEl.textContent = cleanName;
        if (userRoleBadgeEl) userRoleBadgeEl.innerHTML = `${roleName} <i class="fa-solid fa-chevron-down user-pill-caret"></i>`;

        const menuUserFull = document.getElementById('menuUserFullName');
        const menuUserRole = document.getElementById('menuUserRoleBadge');
        if (menuUserFull) menuUserFull.textContent = cleanName;
        if (menuUserRole) menuUserRole.textContent = roleName;

        const userNameEl = document.getElementById('userName');
        if (userNameEl && !userFullNameEl) {
            userNameEl.innerHTML = `<span class="user-fullname">${this.escapeHtml(cleanName)}</span><span class="user-role-badge">${this.escapeHtml(roleName)} <i class="fa-solid fa-chevron-down user-pill-caret"></i></span>`;
        }

        const userPill = document.getElementById('userPill');
        if (userPill) {
            userPill.style.display = 'flex';
            userPill.title = `${cleanName} (${roleName})`;
        }

        this.updateUserDropdownDetails();
    }

    /**
     * Update details inside the User Profile Dropdown Menu (Option A)
     */
    static updateUserDropdownDetails() {
        if (!this.currentUser) return;
        const rawName = this.currentUser.full_name || this.currentUser.username || 'Staff';
        const cleanName = rawName.replace(/\s*\([^)]*\)/g, '').trim() || rawName;
        const role = this.currentUser.role || 'cashier';
        const roleName = this.currentUser.role_name_km && I18nManager.getLang() === 'km'
            ? this.currentUser.role_name_km
            : (this.currentUser.role_name_en && I18nManager.getLang() === 'en'
                ? this.currentUser.role_name_en
                : this.getLocalizedRole(role));

        const dropName = document.getElementById('dropdownUserFullName');
        const dropRole = document.getElementById('dropdownUserRole');
        if (dropName) dropName.textContent = cleanName;
        if (dropRole) dropRole.textContent = roleName;

        const curRole = (this.currentUser.role || '').toLowerCase();
        const isManagerOrAdmin = ['manager', 'owner', 'admin', 'system_admin'].includes(curRole);
        const isWorkerRole = (curRole === 'washer' || curRole === 'mechanic' || curRole === 'technical');
        const hasShift = !!(this.activeShift || PosStorage.getCurrentShift());

        // 2. Spot Audit: Manager/Owner supervisory tool to audit register cash drawer
        const canSpotAudit = !isWorkerRole && hasShift && isManagerOrAdmin;
        const spotAuditBtn = document.getElementById('userMenuSpotAudit');
        if (spotAuditBtn) {
            spotAuditBtn.style.setProperty('display', canSpotAudit ? 'flex' : 'none', 'important');
        }

        // 3. Settings: POS hardware, printer & connection configs
        // Visible in dropdown for staff; non-manager/owner accounts require Owner / Manager / Admin PIN
        const settingsBtn = document.getElementById('userMenuSettings');
        if (settingsBtn) {
            settingsBtn.style.setProperty('display', !isWorkerRole ? 'flex' : 'none', 'important');
        }

        // 4. Backoffice: Administrative management link (Owner, Admin, Manager)
        const backofficeItem = document.getElementById('userMenuBackoffice');
        if (backofficeItem) {
            backofficeItem.style.setProperty('display', isManagerOrAdmin ? 'flex' : 'none', 'important');
        }

        // 5. Divider above Logout: Hide divider if all items above it are hidden
        const menuDivider = document.querySelector('#userMenuDropdown .menu-divider');
        if (menuDivider) {
            const hasAnyAbove = !isWorkerRole || canSpotAudit || isManagerOrAdmin;
            menuDivider.style.display = hasAnyAbove ? 'block' : 'none';
        }
    }

    /**
     * Requirement 4: The POS must not decide what a user is allowed to do.
     * It shows only what the back office says is allowed.
     */
    static hasPermission(permissionCode) {
        if (!this.currentUser) return false;
        if (this.currentUser.role === 'owner') return true;
        const perms = Array.isArray(this.currentUser.permissions) ? this.currentUser.permissions : [];
        return perms.includes(permissionCode);
    }

    static canAnyPermission(permissionCodes) {
        if (!this.currentUser) return false;
        if (this.currentUser.role === 'owner') return true;
        const perms = Array.isArray(this.currentUser.permissions) ? this.currentUser.permissions : [];
        return permissionCodes.some(p => perms.includes(p));
    }

    static canAccessCustomerList() {
        return this.hasPermission('customers.list') || this.hasPermission('customers.view') || this.hasPermission('pos.access');
    }

    /**
     * Requirement 4: Render UI according strictly to back office permissions
     */
    static renderLoggedInState() {
        document.getElementById('viewLogin').style.display = 'none';
        document.getElementById('userPill').style.display = 'flex';
        document.getElementById('btnLogout').style.display = 'inline-flex';
        const menuItemLogout = document.getElementById('menuItemLogout');
        if (menuItemLogout) menuItemLogout.style.display = 'flex';

        this.updateUserHeaderInfo();
        this.applyLayoutPreference();
        this.updatePicturesToggleUI();
        this.renderCatalog();
        this.updateGotposCustomerCard();

        const btnSavedCust = document.getElementById('btnOpenSavedCustomers');
        if (btnSavedCust) {
            btnSavedCust.style.display = this.canAccessCustomerList() ? 'inline-flex' : 'none';
        }

        // Show direct topbar Back Office link for Managers & Owners
        const curRoleForHeader = (this.currentUser?.role || '').toLowerCase();
        const btnBo = document.getElementById('btnHeaderBackoffice');
        if (btnBo) {
            btnBo.style.display = 'none';
        }

        const mainNav = document.getElementById('mainNav');
        const washerNav = document.getElementById('washerNav');
        const mechanicNav = document.getElementById('mechanicNav');

        // Check Back Office Permissions & Roles
        const curRole = (this.currentUser?.role || '').toLowerCase();
        const canWasherDuty = this.hasPermission('washer_jobs.view') || curRole === 'washer';
        const canMechanicDuty = this.hasPermission('mechanic_jobs.view') || curRole === 'technical' || curRole === 'mechanic';
        const canPosAccess = (this.hasPermission('pos.access') || this.hasPermission('pos.create_order')) && curRole !== 'washer' && curRole !== 'technical' && curRole !== 'mechanic';
        const canQueueAccess = this.hasPermission('orders.list') || this.hasPermission('bays.view');
        const canOrdersAccess = this.hasPermission('orders.list');
        const canOilAccess = this.hasPermission('oil_care.list') || this.hasPermission('vehicle_history.list');
        const canCloseDayAccess = (this.hasPermission('daily_close.close') || this.hasPermission('reports.daily_close') || this.hasPermission('pos.close_day') || this.hasPermission('reports.view') || curRole === 'cashier') && curRole !== 'washer' && curRole !== 'technical';

        // Apply tab visibility based on Back Office permissions
        const tabPos = mainNav?.querySelector('[data-view="pos"]');
        const tabQueue = mainNav?.querySelector('[data-view="queue"]');
        const tabOrders = mainNav?.querySelector('[data-view="orders"]');
        const tabOil = mainNav?.querySelector('[data-view="oil"]');
        const tabClose = mainNav?.querySelector('[data-view="close"]');

        if (tabPos) tabPos.style.display = canPosAccess ? '' : 'none';
        if (tabQueue) tabQueue.style.display = canQueueAccess ? '' : 'none';
        if (tabOrders) tabOrders.style.display = canOrdersAccess ? '' : 'none';
        if (tabOil) tabOil.style.display = canOilAccess ? '' : 'none';
        if (tabClose) tabClose.style.display = canCloseDayAccess ? '' : 'none';

        // Only show "Back to Register" for staff who actually have register access (Cashier, Owner, Manager)
        const btnWasherBack = document.getElementById('btnWasherBackToPos');
        if (btnWasherBack) {
            btnWasherBack.style.setProperty('display', canPosAccess ? 'inline-flex' : 'none', 'important');
        }
        const btnQueueBack = document.getElementById('btnQueueBackToPos');
        if (btnQueueBack) {
            btnQueueBack.style.setProperty('display', canPosAccess ? 'inline-flex' : 'none', 'important');
        }
        const btnMechanicBack = document.getElementById('btnMechanicBackToPos');
        if (btnMechanicBack) {
            btnMechanicBack.style.setProperty('display', canPosAccess ? 'inline-flex' : 'none', 'important');
        }

        // Check specialized worker screens (Washer tablet & Technical tablet)
        if (curRole === 'washer' || (canWasherDuty && !canPosAccess && !canCloseDayAccess)) {
            if (mainNav) mainNav.style.display = 'none';
            if (mechanicNav) mechanicNav.style.display = 'none';
            if (washerNav) washerNav.style.display = 'flex';
            const sub = document.getElementById('washerProfileSubtitle');
            if (sub) sub.textContent = `${this.currentUser.full_name} (Washer Duty Screen)`;
            this.switchView('washer');
            this.renderWasherScreen();
        } else if (curRole === 'technical' || curRole === 'mechanic' || (canMechanicDuty && !canPosAccess && !canCloseDayAccess)) {
            if (mainNav) mainNav.style.display = 'none';
            if (washerNav) washerNav.style.display = 'none';
            if (mechanicNav) mechanicNav.style.display = 'flex';
            const sub = document.getElementById('mechanicProfileSubtitle');
            if (sub) sub.textContent = `${this.currentUser.full_name} (Technical Duty Screen)`;
            this.switchView('mechanic');
            this.renderMechanicScreen();
        } else {
            // General / Multi-role (Cashier, Owner, Admin, Manager, Supervisor)
            if (washerNav) washerNav.style.display = 'none';
            if (mechanicNav) mechanicNav.style.display = 'none';
            if (mainNav) mainNav.style.display = 'flex';
            this.renderCatalog();
            this.renderCart();
            this.populateCrewDropdowns();

            // Resolve initial view
            if (canPosAccess) {
                let savedHash = (window.location.hash || '').replace(/^#/, '');
                if (savedHash === 'oil-service' || savedHash === 'oil_service') savedHash = 'oil';
                const isApptHash = (savedHash === 'appointments');
                const savedTab = isApptHash ? 'pos' : (savedHash || sessionStorage.getItem('carwash_pos_active_tab') || 'pos');
                this.switchView(savedTab);
                if (isApptHash) {
                    setTimeout(() => this.openAppointmentModal(), 350);
                }
            } else if (canQueueAccess) {
                this.switchView('queue');
            } else if (canOrdersAccess) {
                this.switchView('orders');
            } else {
                this.switchView('pos');
            }
        }

        // Apply Cashier Controls & Role State (Requirements 1, 2, 6, 8)
        const role = (this.currentUser?.role || '').toLowerCase();
        document.body.classList.toggle('role-cashier', role === 'cashier');

        const endShiftItem = document.getElementById('menuItemEndShift');
        if (endShiftItem) {
            endShiftItem.style.display = (role === 'cashier' || role === 'manager' || role === 'owner') ? 'flex' : 'none';
        }
        const spotAuditItem = document.getElementById('menuItemSpotAudit');
        if (spotAuditItem) {
            spotAuditItem.style.display = (role === 'manager' || role === 'owner' || role === 'admin') ? 'flex' : 'none';
        }

        if (role === 'cashier') {
            this.checkCashierShift();
        }

        this.checkDayLockStatus();
        this.updateOfflineManualBanner();
    }

    static renderLoggedOutState(isIdle = false) {
        this.redirectToLogin(isIdle ? 'idle_timeout' : '');
    }

    static switchView(viewName) {
        if (!viewName) viewName = 'pos';
        if (viewName === 'oil-service' || viewName === 'oil_service') viewName = 'oil';
        if (viewName === 'appointments') {
            this.switchView('pos');
            setTimeout(() => this.openAppointmentModal(), 150);
            return;
        }
        if (viewName === 'close') {
            this.switchView('pos');
            setTimeout(() => this.showEndDayModal(), 150);
            return;
        }

        // Strict role-based screen isolation & security guard
        const curRole = (this.currentUser?.role || '').toLowerCase();
        const isSupervisor = (curRole === 'owner' || curRole === 'admin' || curRole === 'manager');

        if (curRole === 'washer') {
            // Washers are strictly locked to their Washer Command Center
            viewName = 'washer';
        } else if (curRole === 'technical' || curRole === 'mechanic') {
            // Mechanics are strictly locked to their Technical Duty Station
            viewName = 'mechanic';
        } else if (curRole === 'cashier') {
            // Cashiers manage the front desk (Register, Queue Cockpit, Orders, Oil, Shift Close)
            // They do not run worker tablets; if navigated to washer/mechanic, route to queue cockpit
            if (viewName === 'washer' || viewName === 'mechanic') {
                viewName = 'queue';
            }
        }

        this.currentView = viewName;
        if (viewName !== 'pos') {
            this.closeVirtualKeyboard();
        }
        try {
            sessionStorage.setItem('carwash_pos_active_tab', viewName);
            if (window.location.hash !== '#' + viewName) {
                history.replaceState(null, '', '#' + viewName);
            }
        } catch (e) {
            console.warn('Could not store active tab in sessionStorage/hash', e);
        }

        document.querySelectorAll('.nav-tab').forEach(tab => {
            if (tab.getAttribute('data-view') === viewName) {
                tab.classList.add('active');
            } else {
                tab.classList.remove('active');
            }
        });

        document.querySelectorAll('.view-section').forEach(view => view.classList.remove('active'));

        // Dismiss open modals when navigating between major views
        document.querySelectorAll('.modal-backdrop.open').forEach(m => m.classList.remove('open'));

        const target = document.getElementById(`view${viewName.charAt(0).toUpperCase() + viewName.slice(1)}`);
        if (target) {
            target.classList.add('active');
            target.setAttribute('tabindex', '-1');
            target.focus({ preventScroll: true });
        }

        if (viewName === 'pos') {
            this.populateCrewDropdowns();
        } else if (viewName === 'queue') {
            this.renderJobQueue();
        } else if (viewName === 'orders') {
            const search = document.getElementById('searchOrdersPlateInput')?.value.trim() || '';
            this.renderTodayOrders(search, this.currentOrderFilter || 'all');
        } else if (viewName === 'washer') {
            this.renderWasherScreen();
        } else if (viewName === 'mechanic') {
            this.renderMechanicScreen();
        } else if (viewName === 'oil') {
            this.renderOilReminders();
        } else if (viewName === 'close') {
            this.renderDailyClose();
        }
    }

    // ========================================================
    // ========================================================
    // CATALOG & VEHICLE PRICING (REQUIREMENTS 1, 2, 3, 5, 6)
    // ========================================================
    static toggleShowPictures() {
        const staffId = this.currentUser?.id || this.currentUser?.username;
        const cur = PosStorage.getShowPictures(staffId);
        const next = !cur;
        PosStorage.setShowPictures(next, staffId);
        this.updatePicturesToggleUI();
        this.renderCatalog();
    }

    static updatePicturesToggleUI() {
        const staffId = this.currentUser?.id || this.currentUser?.username;
        const show = PosStorage.getShowPictures(staffId);
        const cfg = document.getElementById('cfgShowPictures');
        if (cfg) {
            cfg.checked = show;
        }
    }

    static handleCardImageLoaded(imgEl) {
        if (!imgEl) return;
        imgEl.classList.add('loaded');
        const skeleton = imgEl.parentElement?.querySelector('.media-skeleton-placeholder');
        if (skeleton) skeleton.style.display = 'none';
    }

    static handleCardImageError(imgEl, id) {
        if (!imgEl) return;
        imgEl.style.display = 'none';
        const skeleton = imgEl.parentElement?.querySelector('.media-skeleton-placeholder');
        if (skeleton) skeleton.style.display = 'none';
        const fallback = imgEl.parentElement?.querySelector('.item-card-fallback-icon');
        if (fallback) fallback.style.display = 'flex';
        const btnMagnify = imgEl.parentElement?.querySelector('.btn-card-magnifier');
        if (btnMagnify) btnMagnify.style.display = 'none';
    }

    static async syncProductImagesSilently(products) {
        if (!Array.isArray(products) || products.length === 0) return;
        if (typeof PosImageCache === 'undefined') return;
        await PosImageCache.init();

        for (const prod of products) {
            const prodId = prod.id;
            const imgUrl = prod.image_url || prod.thumb_url;
            const version = prod.image_updated_at || imgUrl || '';

            if (!imgUrl) {
                if (PosImageCache.get(prodId)) {
                    await PosImageCache.remove(prodId);
                }
                continue;
            }

            const cached = PosImageCache.get(prodId);
            // Requirement 4: download picture again ONLY when back office says it changed
            if (cached && cached.version === version && cached.dataUri) {
                continue;
            }

            try {
                const resolvedUrl = this.resolveAssetUrl(imgUrl);
                const dataUri = await this.cacheImageAsDataUri(resolvedUrl);
                if (dataUri) {
                    await PosImageCache.save(prodId, dataUri, version, resolvedUrl);
                }
            } catch (e) {
                console.warn(`Could not cache image for product #${prodId}:`, e);
            }
        }
    }

    static openProductImageModal(id) {
        const catalog = PosStorage.getCatalog();
        if (!catalog) return;

        let item = null;
        let isSvc = false;

        if (String(id).startsWith('svc_')) {
            const svcId = parseInt(String(id).replace('svc_', ''));
            item = (catalog.services || []).find(s => s.id === svcId);
            isSvc = true;
        } else {
            const prodId = parseInt(id);
            item = (catalog.products || []).find(p => p.id === prodId);
        }

        if (!item) return;

        const modal = document.getElementById('modalProductImagePreview');
        if (!modal) return;

        const nameKmEl = document.getElementById('previewProdNameKm');
        const nameEnEl = document.getElementById('previewProdNameEn');
        const imgEl = document.getElementById('previewModalImg');
        const fallbackEl = document.getElementById('previewModalFallbackIcon');
        const priceUsdEl = document.getElementById('previewProdPriceUsd');
        const priceKhrEl = document.getElementById('previewProdPriceKhr');
        const stockEl = document.getElementById('previewProdStock');
        const catEl = document.getElementById('previewProdCategory');
        const brandEl = document.getElementById('previewProdBrand');
        const btnAdd = document.getElementById('btnPreviewAddToCart');

        if (nameKmEl) nameKmEl.textContent = item.name_km || item.name_en;
        if (nameEnEl) nameEnEl.textContent = item.name_en || '';

        const exchangeRate = this.getExchangeRate();
        const priceUsd = isSvc
            ? (catalog.pricing_matrix?.[item.id]?.[this.selectedVehicleType]?.usd || 3.00)
            : parseFloat(item.price_usd || 0);
        const priceKhr = isSvc
            ? (catalog.pricing_matrix?.[item.id]?.[this.selectedVehicleType]?.khr || Math.round(priceUsd * exchangeRate))
            : (item.price_khr ? parseInt(item.price_khr) : Math.round(priceUsd * exchangeRate));

        if (priceUsdEl) priceUsdEl.textContent = `$${priceUsd.toFixed(2)}`;
        if (priceKhrEl) priceKhrEl.textContent = `(${priceKhr.toLocaleString()} ៛)`;

        if (isSvc) {
            if (stockEl) stockEl.textContent = `${item.duration_min || 20} mins`;
            if (catEl) {
                catEl.className = 'item-badge service';
                catEl.textContent = 'Service';
            }
            if (brandEl) brandEl.style.display = 'none';
        } else {
            const stockQty = parseInt(item.stock_qty || 0);
            if (stockEl) {
                if (stockQty <= 0) {
                    stockEl.innerHTML = `<span style="color: var(--danger); font-weight: 700;"><i class="fa-solid fa-circle-xmark"></i> Out of Stock</span>`;
                } else if (stockQty <= (item.min_stock_alert || 5)) {
                    stockEl.innerHTML = `<span style="color: var(--warning); font-weight: 700;"><i class="fa-solid fa-triangle-exclamation"></i> Low: ${stockQty} ${this.escapeHtml(item.unit || '')}</span>`;
                } else {
                    stockEl.innerHTML = `<span style="color: var(--success); font-weight: 700;"><i class="fa-solid fa-circle-check"></i> ${stockQty} ${this.escapeHtml(item.unit || '')}</span>`;
                }
            }
            const isSpare = (item.category === 'spare_part' || item.category === 'oil_filter');
            if (catEl) {
                catEl.className = `item-badge ${isSpare ? 'spare' : 'product'}`;
                catEl.textContent = isSpare ? 'Spare Part' : 'Product';
            }
            if (brandEl) {
                if (item.brand) {
                    brandEl.textContent = item.brand;
                    brandEl.style.display = 'inline-block';
                } else {
                    brandEl.style.display = 'none';
                }
            }
        }

        // Set high-res image (try 600px image_url first, fallback to thumb_url or cached URI)
        const cachedUri = (typeof PosImageCache !== 'undefined') ? PosImageCache.getUri(item.id) : null;
        const fullImgUrl = item.image_url || item.thumb_url;
        const resolvedUrl = fullImgUrl ? this.resolveAssetUrl(fullImgUrl) : null;
        const finalImgSrc = resolvedUrl || cachedUri;

        if (finalImgSrc) {
            if (imgEl) {
                imgEl.style.display = 'block';
                imgEl.src = finalImgSrc;
                imgEl.onerror = () => {
                    imgEl.style.display = 'none';
                    if (fallbackEl) fallbackEl.style.display = 'block';
                };
            }
            if (fallbackEl) fallbackEl.style.display = 'none';
        } else {
            if (imgEl) imgEl.style.display = 'none';
            if (fallbackEl) {
                fallbackEl.style.display = 'block';
                const iconName = isSvc
                    ? this.getValidServiceIcon(item.icon, item.category, item.name_en)
                    : this.getValidProductIcon(item.icon, item.category, item.name_en);
                fallbackEl.innerHTML = `<i class="fa-solid ${iconName}"></i>`;
            }
        }

        if (btnAdd) {
            btnAdd.onclick = () => {
                modal.classList.remove('open');
                if (isSvc) {
                    this.addServiceToCart(item.id);
                } else {
                    this.addProductToCart(item.id);
                }
            };
        }

        modal.classList.add('open');
    }

    static closeProductImageModal() {
        const modal = document.getElementById('modalProductImagePreview');
        if (modal) modal.classList.remove('open');
    }

    /**
     * Check if a service or product matches the currently selected category
     * Supports dynamic category_id from back office with fallback to category code & legacy names
     */
    static itemMatchesCategory(item, type = 'service') {
        if (!this.selectedCategory || this.selectedCategory === 'all') return true;

        const selCat = String(this.selectedCategory);
        const catalog = PosStorage.getCatalog() || {};

        // 1. Direct category_id match (numeric or string)
        if (item.category_id !== undefined && item.category_id !== null && item.category_id !== '') {
            if (String(item.category_id) === selCat) return true;
        }

        // 2. Match by category code looked up from back office categories list
        const categories = catalog.categories || [];
        const catObj = categories.find(c => String(c.id) === selCat);
        if (catObj && catObj.code && item.category) {
            if (item.category === catObj.code) return true;
        }

        // 3. Backward-compatibility for legacy string filters ('wash', 'oil', 'products', 'spare_parts')
        if (type === 'service') {
            if (selCat === 'wash') {
                return ['wash', 'detailing'].includes(item.category) || item.category_id == 1;
            }
            if (selCat === 'oil') {
                return item.category === 'maintenance' || item.category_id == 2;
            }
        } else {
            if (selCat === 'oil') {
                return (item.category === 'engine_oil' || item.category === 'oil_filter' || item.category_id == 3 || item.category_id == 4);
            }
            if (selCat === 'products') {
                return (['care_product', 'fluid', 'engine_oil'].includes(item.category) || item.category_id == 5 || item.category_id == 6);
            }
            if (selCat === 'spare_parts') {
                const isSpare = (item.category === 'spare_part' || item.category === 'oil_filter');
                return isSpare || item.category_id == 4 || item.category_id == 7;
            }
        }

        return false;
    }

    /**
     * Get clean short category display name for compact POS buttons
     */
    static getShortCategoryName(name, lang = 'en') {
        if (!name) return '';
        const trimmed = name.trim();
        const shortMap = {
            // English
            'Car Wash & Detailing': 'Car Wash',
            'Wash & Detailing Services': 'Car Wash',
            'Washing Services': 'Car Wash',
            'Basic Maintenance & Repair': 'Tech Services',
            'Maintenance & Repair': 'Tech Services',
            'Oils & Parts': 'Oils & Parts',
            'Car Care Products': 'Car Care',
            'Care Products': 'Car Care',
            'Spare Parts & Hardware': 'Spare Parts',
            'Accessories & Spare Parts': 'Spare Parts',
            'Engine Oils': 'Engine Oils',
            'Oil Filters': 'Oil Filters',
            'Fluids & Coolants': 'Fluids',
            // Khmer
            'លាងសម្អាត & ថែទាំរថយន្ត': 'លាង & ប៉ូលា',
            'សេវាកម្មលាង & ប៉ូលា': 'លាង & ប៉ូលា',
            'Washing Services': (lang === 'km' ? 'លាង & ប៉ូលា' : 'Car Wash'),
            'Oils & Parts': (lang === 'km' ? 'ប្រេង & គ្រឿង' : 'Oils & Parts'),
            'ជួសជុល & ថែទាំទូទៅ': 'ជួសជុល & ថែទាំ',
            'ទំនិញថែទាំរថយន្ត': 'ផលិតផលថែទាំ',
            'គ្រឿងបន្លាស់ & ផ្នែករឹង': 'គ្រឿងបន្លាស់',
            'ទឹកស្អំ & ទឹកកញ្ចក់': 'ទឹកស្អំ',
            'ប្រេងម៉ាស៊ីន': 'ប្រេងម៉ាស៊ីន',
            'តម្រងប្រេង': 'តម្រងប្រេង'
        };
        return shortMap[trimmed] || trimmed;
    }

    static getCategoryIcon(code, nameEn) {
        const c = (code || '').toLowerCase();
        const n = (nameEn || '').toLowerCase();
        if (c.includes('wash') || n.includes('wash')) return 'fa-car-side';
        if (c === 'oil' || c === 'engine_oil' || n.includes('engine oil')) return 'fa-oil-can';
        if (c.includes('oil_part') || (n.includes('oil') && n.includes('part')) || c.includes('part') || n.includes('part')) return 'fa-droplet';
        if (c.includes('repair') || c.includes('maint') || n.includes('maintenance') || n.includes('repair')) return 'fa-wrench';
        if (c.includes('filter') || n.includes('filter')) return 'fa-filter';
        if (c.includes('fluid') || c.includes('coolant') || n.includes('fluid') || n.includes('coolant')) return 'fa-temperature-half';
        if (c.includes('care') || n.includes('care') || n.includes('polish')) return 'fa-wand-magic-sparkles';
        if (c.includes('spare') || n.includes('spare')) return 'fa-gear';
        return 'fa-box-archive';
    }

    /**
     * Render vertical Category Column buttons dynamically from Back Office categories
     * First button is 'All', followed by categories in back office order (sort_order ASC, id ASC).
     * Buttons display short names without icons for clean spacing and zero word breaking.
     * Dims categories with no active items for the currently selected vehicle type.
     */
    static renderCategories() {
        const sidebar = document.getElementById('categorySidebar');
        if (!sidebar) return;

        const btnPictures = document.getElementById('btnTogglePictures');
        const catalog = PosStorage.getCatalog() || {};
        const lang = I18nManager.getLang() || 'km';
        const vtype = this.selectedVehicleType;
        const matrix = catalog.pricing_matrix || {};
        const services = catalog.services || [];
        const products = catalog.products || [];

        // 1. Get categories from catalog (back office API) or fallback
        let categories = [];
        const rawCategories = catalog.categories;
        const hasServerCategories = Array.isArray(rawCategories) && rawCategories.length > 0;

        if (hasServerCategories) {
            categories = rawCategories
                .filter(c => c.type !== 'expense' && (c.is_active === undefined || c.is_active == 1 || c.is_active === true))
                .filter(c => {
                    const catId = String(c.id);
                    const catCode = c.code;
                    const hasAnySvc = services.some(s => (s.category_id && String(s.category_id) === catId) || (s.category && s.category === catCode));
                    const hasAnyProd = products.some(p => (p.category_id && String(p.category_id) === catId) || (p.category && p.category === catCode));
                    return hasAnySvc || hasAnyProd;
                })
                .sort((a, b) => (parseInt(a.sort_order || 0) - parseInt(b.sort_order || 0)) || (parseInt(a.id || 0) - parseInt(b.id || 0)));
        } else {
            // Fallback to legacy categories if cached catalog has no categories list
            categories = [
                { id: 'wash', code: 'wash', name_en: 'Car Wash', name_km: 'លាង & ប៉ូលា' },
                { id: 'oil', code: 'oil', name_en: 'Engine Oils', name_km: 'ប្រេងម៉ាស៊ីន' },
                { id: 'repair', code: 'repair', name_en: 'Maintenance', name_km: 'ជួសជុល & ថែទាំ' },
                { id: 'products', code: 'products', name_en: 'Car Care', name_km: 'ផលិតផលថែទាំ' },
                { id: 'spare_parts', code: 'spare_parts', name_en: 'Spare Parts', name_km: 'គ្រឿងបន្លាស់' }
            ];
        }

        // If currently selected category no longer exists in categories list (and not 'all'), reset to 'all'
        if (this.selectedCategory !== 'all') {
            const exists = categories.some(c => String(c.id) === String(this.selectedCategory) || c.code === this.selectedCategory);
            if (!exists) {
                this.selectedCategory = 'all';
            }
        }

        // Helper to check if category has active items for selected vehicle type
        const hasActiveItems = (cat) => {
            const catId = String(cat.id);
            const catCode = cat.code;

            // Check active services with valid price for vehicle type
            const hasSvc = services.some(svc => {
                if (svc.is_active !== undefined && svc.is_active != 1 && svc.is_active !== true) return false;
                const matches = (svc.category_id && String(svc.category_id) === catId) || (svc.category && svc.category === catCode);
                if (!matches) return false;
                const p = matrix[svc.id]?.[vtype];
                return p !== undefined && p !== null && ((typeof p === 'object' && (p.usd > 0 || p.khr > 0)) || (typeof p === 'number' && p > 0));
            });
            if (hasSvc) return true;

            // Check active products
            const hasProd = products.some(prod => {
                if (prod.is_active !== undefined && prod.is_active != 1 && prod.is_active !== true) return false;
                return (prod.category_id && String(prod.category_id) === catId) || (prod.category && prod.category === catCode);
            });
            return hasProd;
        };

        const targetContainer = document.getElementById('categoryListWrap') || sidebar;
        const prevScroll = targetContainer.scrollTop;

        // Remove old category buttons (preserve Pictures toggle button)
        targetContainer.querySelectorAll('.category-pill:not(.pictures-toggle-pill)').forEach(el => el.remove());
        if (targetContainer !== sidebar) {
            sidebar.querySelectorAll(':scope > .category-pill:not(.pictures-toggle-pill)').forEach(el => el.remove());
        }

        // 2. Build "All" Button (With GOTPOS 3D asset)
        const allBtn = document.createElement('button');
        allBtn.type = 'button';
        allBtn.className = 'category-pill' + (this.selectedCategory === 'all' ? ' active' : '');
        allBtn.setAttribute('data-cat', 'all');
        const allText = (lang === 'km') ? (I18nManager.t('allCategories') || 'ទាំងអស់') : (I18nManager.t('allCategories') || 'All');
        allBtn.innerHTML = `<img src="icons/cat-all.png" alt="All" class="category-icon-img"><span class="pill-text">${allText}</span>`;
        allBtn.title = (lang === 'km') ? 'មុខទំនិញទាំងអស់' : 'All Items';
        allBtn.addEventListener('click', () => {
            sidebar.querySelectorAll('.category-pill:not(.pictures-toggle-pill)').forEach(p => p.classList.remove('active'));
            allBtn.classList.add('active');
            this.selectedCategory = 'all';
            const searchInput = document.getElementById('posGlobalSearchInput');
            if (searchInput && searchInput.value) {
                searchInput.value = '';
                const clearBtn = document.getElementById('btnPosSearchClear');
                if (clearBtn) clearBtn.style.display = 'none';
            }
            this.renderCatalog();
        });
        if (targetContainer !== sidebar) {
            targetContainer.appendChild(allBtn);
        } else if (btnPictures) {
            sidebar.insertBefore(allBtn, btnPictures);
        } else {
            sidebar.appendChild(allBtn);
        }

        // 3. Build Category Buttons from Back Office (GOTPOS 3D icons)
        const defaultCategoryImages = [
            'cat-clothing.png',
            'cat-footwear.png',
            'cat-watches.png',
            'cat-food.png',
            'cat-accessories.png',
            'cat-electronics.png',
            'cat-bags.png',
            'cat-beauty.png',
            'cat-fitness.png'
        ];

        const catImageMap = {
            'all': 'cat-all.png',
            'wash': 'cat-clothing.png',
            '1': 'cat-clothing.png',
            'parts': 'cat-footwear.png',
            '636': 'cat-footwear.png',
            'oil_part': 'cat-footwear.png',
            'oil': 'cat-food.png',
            'engine_oil': 'cat-food.png',
            '3': 'cat-food.png',
            'repair': 'cat-watches.png',
            '2': 'cat-watches.png',
            'maint': 'cat-watches.png',
            'filter': 'cat-accessories.png',
            'oil_filter': 'cat-accessories.png',
            '4': 'cat-accessories.png',
            'fluid': 'cat-electronics.png',
            'coolant': 'cat-electronics.png',
            '5': 'cat-electronics.png',
            'care': 'cat-beauty.png',
            'products': 'cat-beauty.png',
            'care_product': 'cat-beauty.png',
            '6': 'cat-beauty.png',
            'spare_parts': 'cat-bags.png',
            'spare_part': 'cat-bags.png',
            'spare': 'cat-bags.png',
            '7': 'cat-bags.png',
            'clothing': 'cat-clothing.png',
            'footwear': 'cat-footwear.png',
            'watches': 'cat-watches.png',
            'food': 'cat-food.png',
            'accessories': 'cat-accessories.png',
            'electronics': 'cat-electronics.png',
            'bags': 'cat-bags.png',
            'beauty': 'cat-beauty.png',
            'fitness': 'cat-fitness.png'
        };

        categories.forEach((cat, index) => {
            const catId = String(cat.id);
            const isSelected = (String(this.selectedCategory) === catId || this.selectedCategory === cat.code);
            const activeItemsExist = hasActiveItems(cat);

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'category-pill' + (isSelected ? ' active' : '') + (!activeItemsExist ? ' dimmed' : '');
            btn.setAttribute('data-cat', catId);
            if (cat.code) btn.setAttribute('data-code', cat.code);

            // Display short name in active language only; fall back to English if no Khmer name exists
            let rawName = '';
            if (lang === 'km') {
                rawName = (cat.name_km && cat.name_km.trim()) ? cat.name_km.trim() : (cat.name_en || cat.code || '');
            } else {
                rawName = (cat.name_en && cat.name_en.trim()) ? cat.name_en.trim() : (cat.name_km || cat.code || '');
            }

            const displayName = this.getShortCategoryName(rawName, lang);
            const fullName = (lang === 'km') ? (cat.name_km || cat.name_en) : (cat.name_en || cat.name_km);

            const codeKey = (cat.code || '').toLowerCase();
            const idKey = String(cat.id || '').toLowerCase();
            const imgFile = catImageMap[codeKey] || catImageMap[idKey] || defaultCategoryImages[index % defaultCategoryImages.length];

            btn.innerHTML = `<img src="icons/${imgFile}" alt="${this.escapeHtml(displayName)}" class="category-icon-img"><span>${this.escapeHtml(displayName)}</span>`;
            btn.title = fullName || displayName;

            if (!activeItemsExist) {
                const noItemsMsg = (lang === 'km') ? 'គ្មានសេវាកម្ម ឬទំនិញសម្រាប់ប្រភេទយានយន្តនេះទេ' : 'No active items for this vehicle type';
                btn.title = `${fullName || displayName} (${noItemsMsg})`;
            }

            btn.addEventListener('click', () => {
                sidebar.querySelectorAll('.category-pill:not(.pictures-toggle-pill)').forEach(p => p.classList.remove('active'));
                btn.classList.add('active');
                this.selectedCategory = catId;
                const searchInput = document.getElementById('posGlobalSearchInput');
                if (searchInput && searchInput.value) {
                    searchInput.value = '';
                    const clearBtn = document.getElementById('btnPosSearchClear');
                    if (clearBtn) clearBtn.style.display = 'none';
                }
                this.renderCatalog();
            });

            if (targetContainer !== sidebar) {
                targetContainer.appendChild(btn);
            } else if (btnPictures) {
                sidebar.insertBefore(btn, btnPictures);
            } else {
                sidebar.appendChild(btn);
            }
        });

        if (prevScroll > 0) {
            targetContainer.scrollTop = prevScroll;
        }
    }

    static renderCatalog() {
        const grid = document.getElementById('catalogGrid');
        if (!grid) return;

        // Ensure category buttons exist in sidebar
        const currentPills = document.querySelectorAll('#categorySidebar .category-pill:not(.pictures-toggle-pill)');
        if (currentPills.length <= 1) {
            this.renderCategories();
        }

        const catalog = PosStorage.getCatalog();
        if (!catalog) {
            grid.innerHTML = `
                <div style="grid-column: 1 / -1; text-align: center; padding: 3rem; color: var(--text-muted);">
                    <i class="fa-solid fa-spinner fa-spin" style="font-size: 2rem; margin-bottom: 0.5rem;"></i>
                    <p>Loading Catalog from Back Office...</p>
                </div>
            `;
            return;
        }

        const showPictures = PosStorage.getShowPictures();
        grid.className = showPictures ? 'catalog-grid picture-grid' : 'catalog-grid compact-grid';
        const vtype = this.selectedVehicleType;
        const matrix = catalog.pricing_matrix || {};
        const exchangeRate = this.getExchangeRate();
        let html = '';

        // 1. Services
        const services = catalog.services || [];
        const showServices = !this.isWalkInGuestSelected();
        services.forEach(svc => {
            if (!showServices) return;
            if (!this.itemMatchesCategory(svc, 'service')) return;

            const priceObj = matrix[svc.id]?.[vtype] || { usd: 3.00, khr: 12300 };
            const priceUsd = (typeof priceObj === 'number') ? priceObj : (priceObj.usd || 0);
            const priceKhr = (typeof priceObj === 'object' && priceObj.khr) ? priceObj.khr : Math.round(priceUsd * exchangeRate);
            const svcIcon = this.getValidServiceIcon(svc.icon, svc.category, svc.name_en);
            const rawSvcImg = svc.image_url || svc.thumb_url;
            const svcImg = rawSvcImg ? this.resolveAssetUrl(rawSvcImg) : null;
            const svcImgWithVer = svcImg ? `${svcImg}?v=${encodeURIComponent(svc.image_updated_at || '')}` : null;

            const isKm = (I18nManager.getLang() === 'km');
            const isMech = this.isMechanicalService(svc);
            const svcBadgeHtml = isMech
                ? `<span class="card-tag-type mechanical"><i class="fa-solid fa-wrench"></i> MECHANICAL</span>`
                : `<span class="card-tag-type wash"><i class="fa-solid fa-shower"></i> WASH</span>`;
            const compactBadgeHtml = isMech
                ? `<span class="item-badge mechanical" style="background:#fef3c7;color:#b45309;font-weight:700;"><i class="fa-solid fa-wrench"></i> Mech</span>`
                : `<span class="item-badge wash" style="background:#e0f2fe;color:#0369a1;font-weight:700;"><i class="fa-solid fa-shower"></i> Wash</span>`;
            const svcWait = (this.currentWaitData?.services_wait || this.currentWaitData?.services)?.[svc.id];
            const svcWaitText = svcWait ? (isKm ? (svcWait.wait_text_km || svcWait.wait_text_en) : svcWait.wait_text_en) : '';
            const hideWait = (!this.isOnline || !navigator.onLine || (Date.now() - (this.lastSyncSuccessTime || Date.now()) > 60000));
            const waitDisplay = (svcWaitText && !hideWait) ? 'inline-flex' : 'none';

            if (showPictures) {
                // Picture Mode: Identical Top Media Box & Sizing
                const hasSvcImg = !!svcImgWithVer;
                html += `
                    <div class="pos-item-card card-picture-mode"
                         data-svc-id="${svc.id}"
                         data-category="${this.escapeHtml(svc.category || '')}"
                         onclick="PosApp.addServiceToCart(${svc.id})">
                        ${svcBadgeHtml}
                        <span class="card-tag-status duration"><i class="fa-solid fa-circle text-success" style="font-size: 0.45rem;"></i> ${svc.duration_min || 20}m</span>
                        <span class="service-wait-time-badge" data-service-id="${svc.id}" style="display: ${waitDisplay};"><i class="fa-regular fa-clock"></i> ${svcWaitText || ''}</span>
                        <div class="item-card-media-box">
                            ${hasSvcImg ? `
                                <div class="media-skeleton-placeholder"></div>
                                <img class="item-card-img" src="${svcImgWithVer}" loading="lazy" alt="" onload="PosApp.handleCardImageLoaded(this)" onerror="PosApp.handleCardImageError(this, 'svc_${svc.id}')">
                                <div class="item-card-fallback-icon" style="color: var(--primary); display: none;">
                                    <i class="fa-solid ${svcIcon}"></i>
                                </div>
                                <button type="button" class="btn-card-magnifier" title="Zoom" onclick="event.stopPropagation(); PosApp.openProductImageModal('svc_${svc.id}');">
                                    <i class="fa-solid fa-magnifying-glass-plus"></i>
                                </button>
                            ` : `
                                <div class="item-card-fallback-icon" style="color: var(--primary); display: flex;">
                                    <i class="fa-solid ${svcIcon}"></i>
                                </div>
                            `}
                        </div>
                        <div class="item-card-body">
                            <div class="item-titles">
                                <div class="item-name-km">${this.escapeHtml(svc.name_km || svc.name_en)}</div>
                                <div class="item-name-en">${this.escapeHtml(svc.name_en)}</div>
                            </div>
                            <div class="item-meta-row">
                                <div class="item-price-block">
                                    <span class="item-price-usd">$${priceUsd.toFixed(2)}</span>
                                    <span class="item-price-khr" style="display: none;">${priceKhr.toLocaleString()} ៛</span>
                                </div>
                                <button type="button" class="btn-card-add" onclick="event.stopPropagation(); PosApp.addServiceToCart(${svc.id})">Add +</button>
                            </div>
                        </div>
                    </div>
                `;
            } else {
                // Compact Mode
                const svcIconHtml = svcImgWithVer
                    ? `<img src="${svcImgWithVer}" alt="" style="width: 100%; height: 100%; object-fit: contain; border-radius: var(--radius-sm);" onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.style.display='inline-block';"><i class="fa-solid ${svcIcon}" style="display: none;"></i>`
                    : `<i class="fa-solid ${svcIcon}"></i>`;

                html += `
                    <div class="pos-item-card compact-mode"
                         data-svc-id="${svc.id}"
                         data-category="${this.escapeHtml(svc.category || '')}"
                         onclick="PosApp.addServiceToCart(${svc.id})">
                        <div class="compact-card-badges">
                            <span class="item-duration-badge"><i class="fa-regular fa-clock"></i> ${svc.duration_min || 20}m</span>
                            <span class="service-wait-time-badge" data-service-id="${svc.id}" style="display: ${waitDisplay};"><i class="fa-regular fa-clock"></i> ${svcWaitText || ''}</span>
                            ${compactBadgeHtml}
                        </div>
                        <div class="item-icon">
                            ${svcIconHtml}
                        </div>
                        <div class="item-titles">
                            <div class="item-name-km">${this.escapeHtml(svc.name_km || svc.name_en)}</div>
                            <div class="item-name-en">${this.escapeHtml(svc.name_en)}</div>
                        </div>
                        <div class="item-meta-row">
                            <div class="item-price-block">
                                <span class="item-price-usd">$${priceUsd.toFixed(2)}</span>
                                <span class="item-price-khr" style="display: none;">${priceKhr.toLocaleString()} ៛</span>
                            </div>
                            <button type="button" class="btn-card-add" onclick="event.stopPropagation(); PosApp.addServiceToCart(${svc.id})">Add +</button>
                        </div>
                    </div>
                `;
            }
        });

        // 2. Products & Spare Parts
        const products = catalog.products || [];
        products.forEach(prod => {
            const isSpare = (prod.category === 'spare_part' || prod.category === 'oil_filter');
            if (!this.itemMatchesCategory(prod, 'product')) return;

            const priceUsd = parseFloat(prod.price_usd || 0);
            const priceKhr = prod.price_khr ? parseInt(prod.price_khr) : Math.round(priceUsd * exchangeRate);
            const stockQty = parseInt(prod.stock_qty || 0);
            const prodIcon = this.getValidProductIcon(prod.icon, prod.category, prod.name_en);

            // Check offline cache first, then image_url, then thumb_url
            const cachedUri = (typeof PosImageCache !== 'undefined') ? PosImageCache.getUri(prod.id) : null;
            const rawProdImg = prod.image_url || prod.thumb_url;
            const netImgUrl = rawProdImg ? this.resolveAssetUrl(rawProdImg) : null;
            const netImgWithVer = netImgUrl ? `${netImgUrl}?v=${encodeURIComponent(prod.image_updated_at || '')}` : null;
            const finalImgSrc = cachedUri || netImgWithVer;

            let iconColor = '#0284c7';
            if (isSpare) iconColor = '#475569';
            else if (prod.category === 'engine_oil') iconColor = '#d97706';
            else if (prod.category === 'oil_filter') iconColor = '#0891b2';
            else if (prod.category === 'fluid') iconColor = '#0284c7';
            else if (prod.category === 'care_product') iconColor = '#7c3aed';

            let stockTag = `<span class="item-stock-tag">Stock: ${stockQty}</span>`;
            let stockStatusBadge = `<span class="card-tag-status in-stock">${stockQty} in stock</span>`;
            if (stockQty <= 0) {
                stockTag = `<span class="item-stock-tag out">Out of Stock</span>`;
                stockStatusBadge = `<span class="card-tag-status out-of-stock">Out of Stock</span>`;
            } else if (stockQty <= (prod.min_stock_alert || 5)) {
                stockTag = `<span class="item-stock-tag low">Low: ${stockQty}</span>`;
                stockStatusBadge = `<span class="card-tag-status low-stock">Low: ${stockQty}</span>`;
            }

            if (showPictures) {
                // Picture Mode: Identical Top Media Box & Sizing
                const hasPic = !!finalImgSrc;
                html += `
                    <div class="pos-item-card card-picture-mode card-product"
                         data-prod-id="${prod.id}"
                         data-category="${this.escapeHtml(prod.category || '')}"
                         data-brand="${this.escapeHtml(prod.brand || '')}"
                         onclick="PosApp.addProductToCart(${prod.id})">
                        <span class="card-tag-type ${isSpare ? 'part' : 'product'}">${isSpare ? 'PART' : 'PRODUCT'}</span>
                        ${stockStatusBadge}
                        <div class="item-card-media-box">
                            ${hasPic ? `
                                <div class="media-skeleton-placeholder"></div>
                                <img class="item-card-img" src="${finalImgSrc}" loading="lazy" alt="" onload="PosApp.handleCardImageLoaded(this)" onerror="PosApp.handleCardImageError(this, ${prod.id})">
                                <div class="item-card-fallback-icon" style="color: ${iconColor}; display: none;">
                                    <i class="fa-solid ${prodIcon}"></i>
                                </div>
                                <button type="button" class="btn-card-magnifier" title="Zoom" onclick="event.stopPropagation(); PosApp.openProductImageModal(${prod.id});">
                                    <i class="fa-solid fa-magnifying-glass-plus"></i>
                                </button>
                            ` : `
                                <div class="item-card-fallback-icon" style="color: ${iconColor}; display: flex;">
                                    <i class="fa-solid ${prodIcon}"></i>
                                </div>
                            `}
                        </div>
                        <div class="item-card-body">
                            <div class="item-titles">
                                <div class="item-name-km">${this.escapeHtml(prod.name_km || prod.name_en)}</div>
                                <div class="item-name-en">${this.escapeHtml(prod.name_en)}</div>
                            </div>
                            <div class="item-meta-row">
                                <div class="item-price-block">
                                    <span class="item-price-usd">$${priceUsd.toFixed(2)}</span>
                                    <span class="item-price-khr" style="display: none;">${priceKhr.toLocaleString()} ៛</span>
                                </div>
                                <button type="button" class="btn-card-add" onclick="event.stopPropagation(); PosApp.addProductToCart(${prod.id})">Add +</button>
                            </div>
                        </div>
                    </div>
                `;
            } else {
                // Compact Mode
                const prodIconHtml = finalImgSrc
                    ? `<img src="${finalImgSrc}" alt="" style="width: 100%; height: 100%; object-fit: contain; border-radius: var(--radius-sm);" onerror="this.style.display='none'; if (this.nextElementSibling) this.nextElementSibling.style.display='inline-block';"><i class="fa-solid ${prodIcon}" style="display: none;"></i>`
                    : `<i class="fa-solid ${prodIcon}"></i>`;

                html += `
                    <div class="pos-item-card compact-mode"
                         data-prod-id="${prod.id}"
                         data-category="${this.escapeHtml(prod.category || '')}"
                         data-brand="${this.escapeHtml(prod.brand || '')}"
                         onclick="PosApp.addProductToCart(${prod.id})">
                        <div class="compact-card-badges">
                            ${stockTag}
                            <span class="item-badge ${isSpare ? 'spare' : 'product'}">${isSpare ? 'Part' : 'Product'}</span>
                        </div>
                        <div class="item-icon" style="color: ${iconColor};">
                            ${prodIconHtml}
                        </div>
                        <div class="item-titles">
                            <div class="item-name-km">${this.escapeHtml(prod.name_km || prod.name_en)}</div>
                            <div class="item-name-en">${this.escapeHtml(prod.name_en)}</div>
                        </div>
                        <div class="item-meta-row">
                            <div class="item-price-block">
                                <span class="item-price-usd">$${priceUsd.toFixed(2)}</span>
                                <span class="item-price-khr" style="display: none;">${priceKhr.toLocaleString()} ៛</span>
                            </div>
                            <button type="button" class="btn-card-add" onclick="event.stopPropagation(); PosApp.addProductToCart(${prod.id})">Add +</button>
                        </div>
                    </div>
                `;
            }
        });

        if (html === '' && !showServices &&
            services.some(service => this.itemMatchesCategory(service, 'service')) &&
            !products.some(product => this.itemMatchesCategory(product, 'product'))) {
            html = `
                <div class="pos-catalog-empty-state" style="grid-column: 1 / -1; text-align: center; padding: 3rem; color: var(--text-muted);">
                    <i class="fa-solid fa-user-check" style="font-size: 2.2rem; display: block; margin-bottom: 0.6rem; opacity: 0.55;"></i>
                    <p style="font-size: 0.95rem; font-weight: 600; line-height: 1.5;">Please select a customer to see services.</p>
                </div>
            `;
        }

        if (html === '') {
            const noItemsText = (I18nManager.getLang() === 'km') ? 'មិនមានសេវាកម្ម ឬទំនិញក្នុងក្រុមនេះទេ' : 'No items found in this category';
            html = `
                <div style="grid-column: 1 / -1; text-align: center; padding: 3rem; color: var(--text-muted);">
                    <i class="fa-solid fa-box-open" style="font-size: 2.2rem; display: block; margin-bottom: 0.6rem; opacity: 0.4;"></i>
                    <p style="font-size: 0.95rem; font-weight: 600; line-height: 1.5;">${noItemsText}</p>
                </div>
            `;
        }

        grid.innerHTML = html;
        const firstCatalogChild = grid.firstElementChild;
        if (firstCatalogChild && !firstCatalogChild.classList.contains('pos-item-card')) {
            firstCatalogChild.classList.add('pos-catalog-empty-state');
        }
        this.updateCatalogCartBadges();

        // Re-apply active search filter if search input has text
        const searchInput = document.getElementById('posGlobalSearchInput');
        if (searchInput && searchInput.value.trim()) {
            this.handleGlobalSearch(searchInput.value);
        }
    }


    static updateCatalogCartBadges() {
        const inCartSvcIds = new Set(
            (this.cart || [])
                .filter(it => it.type === 'service')
                .map(it => String(it.service_id || it.id))
        );
        const inCartProdIds = new Set(
            (this.cart || [])
                .filter(it => it.type === 'product')
                .map(it => String(it.product_id || it.id))
        );

        document.querySelectorAll('#catalogGrid .pos-item-card').forEach(card => {
            const svcId = card.getAttribute('data-svc-id');
            const prodId = card.getAttribute('data-prod-id');
            const isInCart = (svcId && inCartSvcIds.has(String(svcId))) ||
                (prodId && inCartProdIds.has(String(prodId)));
            card.classList.toggle('in-cart', isInCart);
        });
    }

    static updateVehiclePricesInCart(showNotice = false) {
        const catalog = PosStorage.getCatalog();
        if (!catalog) return;

        const matrix = catalog.pricing_matrix || {};
        const vtype = this.selectedVehicleType;
        const exchangeRate = this.getExchangeRate();
        let changedCount = 0;

        this.cart.forEach(item => {
            if (item.is_member_benefit || item.is_upsell) return;
            if (item.type === 'service' && item.service_id) {
                const priceObj = matrix[item.service_id]?.[vtype];
                if (priceObj) {
                    const newUsd = (typeof priceObj === 'number') ? priceObj : (priceObj.usd !== undefined ? priceObj.usd : item.price_usd);
                    if (Math.abs(item.price_usd - newUsd) > 0.001) {
                        changedCount++;
                        item.price_usd = newUsd;
                        item.price_khr = (typeof priceObj === 'object' && priceObj.khr) ? priceObj.khr : Math.round(newUsd * exchangeRate);
                    }
                }
            }
        });

        this.renderCart();

        if (showNotice && changedCount > 0) {
            const notice = I18nManager.t('cartRepricedNotice') || 'Cart services re-priced for new vehicle type';
            this.showToastNotice(notice, 'info');
        }
    }

    // ========================================================
    // CART OPERATIONS
    // ========================================================
    static hasRegisteredCustomer() {
        const customerId = Number(this.currentCustomer?.customer_id || 0);
        return Number.isInteger(customerId) && customerId > 0;
    }

    static isWalkInGuestSelected() {
        return this.currentCustomer?.is_walk_in_guest === true;
    }

    static cartContainsServices() {
        return (this.cart || []).some(item => ['service', 'repair'].includes(item.type));
    }

    static normalizePlateForVisit(plate) {
        return String(plate || '').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '');
    }

    static requireRegisteredCustomerForServices() {
        this.showToastNotice(
            'Choose or add a registered customer before adding a service.',
            'warning'
        );
        this.openCustomerSelectModal();
    }

    static async addServiceToCart(serviceId, options = {}) {
        if (!this.hasRegisteredCustomer()) {
            this.requireRegisteredCustomerForServices();
            return;
        }

        const catalog = PosStorage.getCatalog();
        if (!catalog) return;

        const svc = (catalog.services || []).find(s => s.id === serviceId);
        if (!svc) return;

        const customerPlate = (this.currentCustomer?.plate || '').trim();
        this.visitAddContext = null;
        if (customerPlate) {
            try {
                const visitResult = await PosApi.getActiveServiceVisit(customerPlate);
                const visit = visitResult?.visit;
                if (visit) {
                    const locationLabel = visit.location?.type === 'bay'
                        ? `Bay ${visit.location.bay_number}`
                        : 'the waiting queue';
                    const question = visit.location?.type === 'bay'
                        ? `This car is in ${locationLabel}. Add this service to the current visit?`
                        : `This car is in the waiting queue. Add this service to the current visit?`;
                    if (!options.skipVisitPrompt) {
                        const confirmed = await this.showAppConfirm(question, 'Add service to current visit', {
                            confirmLabel: 'Add',
                            cancelLabel: 'Cancel'
                        });
                        if (!confirmed) return;
                    }
                    this.visitAddContext = {
                        order_id: Number(visit.order.id),
                        plate: this.normalizePlateForVisit(customerPlate),
                        location: visit.location,
                        payment_status: visit.order.payment_status,
                        outstanding_usd: Number(visit.order.total_usd || 0)
                    };
                }
            } catch (error) {
                this.showToastNotice(error.message || 'Unable to verify the car’s current visit. Please try again.', 'error');
                return;
            }
        }

        const vtype = this.selectedVehicleType;
        const matrix = catalog.pricing_matrix || {};
        const exchangeRate = this.getExchangeRate();

        const priceObj = matrix[svc.id]?.[vtype] || { usd: 3.00, khr: 12300 };
        const priceUsd = (typeof priceObj === 'number') ? priceObj : (priceObj.usd || 3.00);
        const priceKhr = (typeof priceObj === 'object' && priceObj.khr) ? priceObj.khr : Math.round(priceUsd * exchangeRate);

        let finalPriceUsd = priceUsd;
        let finalPriceKhr = priceKhr;
        let isMemberBenefit = false;
        let benefitNote = '';

        // Check if customer has an included free benefit for this service (Requirement 1: Included services show at no charge automatically)
        if (this.currentCustomerBenefits && Array.isArray(this.currentCustomerBenefits)) {
            const benefit = this.currentCustomerBenefits.find(b => Number(b.service_id) === Number(svc.id) && b.auto_free && !b.is_used_up);
            if (benefit) {
                const usedInCart = this.cart.filter(it => it.type === 'service' && Number(it.service_id) === Number(svc.id) && it.is_member_benefit).reduce((sum, it) => sum + (it.qty || 1), 0);
                if (usedInCart < benefit.remaining) {
                    finalPriceUsd = 0.00;
                    finalPriceKhr = 0;
                    isMemberBenefit = true;
                    benefitNote = 'Included Member Benefit (No Charge)';
                }
            }
        }

        // Prevent accidental duplicate service selections (Task 2)
        const existing = this.cart.find(it => it.type === 'service' && Number(it.service_id) === Number(svc.id));
        if (existing) {
            this.showCartToast(I18nManager.t('serviceAlreadyInCart') || 'សេវាកម្មនេះបានបញ្ចូលក្នុងកន្ត្រករួចរាល់ (Service already in cart)');
            return;
        }

        this.cart.push({
            type: 'service',
            service_id: svc.id,
            product_id: null,
            name_en: svc.name_en,
            name_km: svc.name_km,
            category: svc.category,
            price_usd: finalPriceUsd,
            price_khr: finalPriceKhr,
            is_member_benefit: isMemberBenefit,
            note: benefitNote,
            qty: 1
        });

        this.renderCart();
    }

    static getInstallServiceForProduct(product, catalog) {
        const services = catalog?.services || [];
        const productServiceId = Number(product?.install_service_id || 0);
        if (productServiceId) {
            return services.find(service => Number(service.id) === productServiceId) || null;
        }

        const categories = catalog?.categories || [];
        const category = categories.find(cat => cat.type === 'product' && (
            (product.category_id !== null && product.category_id !== undefined && String(cat.id) === String(product.category_id)) ||
            (product.category && String(cat.code) === String(product.category))
        ));
        const serviceId = Number(category?.install_service_id || 0);
        if (!serviceId) return null;
        return services.find(service => Number(service.id) === serviceId) || null;
    }

    static async addProductToCart(productId) {
        const catalog = PosStorage.getCatalog();
        if (!catalog) return;

        const prod = (catalog.products || []).find(p => p.id == productId || String(p.id) === String(productId));
        if (!prod) return;

        // Requirement 5: Out of stock check with Manager PIN override
        const stockQty = parseInt(prod.stock_qty !== undefined ? prod.stock_qty : 99);
        if (stockQty <= 0) {
            this.pendingStockOverrideProd = prod;
            const modal = document.getElementById('modalStockAlert');
            if (modal) {
                const titleEl = document.getElementById('stockAlertTitle');
                const nameEl = document.getElementById('stockAlertItemName');
                const msgEl = document.getElementById('stockAlertMessage');
                if (titleEl) titleEl.textContent = 'Out of Stock / អស់ពីស្តុក';
                if (nameEl) nameEl.textContent = `${prod.name_km || prod.name_en} (${prod.name_en})`;
                if (msgEl) msgEl.textContent = 'This product is out of stock (Stock: 0). Adding this item is blocked unless authorized by Manager PIN.';
                modal.classList.add('open');
            } else {
                alert('This product is out of stock. Manager PIN override required.');
            }
            return;
        }

        const exchangeRate = this.getExchangeRate();
        const priceUsd = parseFloat(prod.price_usd || 0);
        const priceKhr = prod.price_khr ? parseInt(prod.price_khr) : Math.round(priceUsd * exchangeRate);
        const type = (prod.category === 'spare_part' || prod.category === 'oil_filter') ? 'spare_part' : 'product';

        // Never change price of items already in open order (Requirement 2: Stock limit check)
        const existing = this.cart.find(it => it.product_id === prod.id && Math.abs(it.price_usd - priceUsd) < 0.001);
        if (existing) {
            if (existing.qty + 1 > stockQty) {
                const limitMsg = (I18nManager.t('stockLimitReached') || 'Stock limit reached (only {n} available in stock)').replace('{n}', stockQty);
                this.showToastNotice(limitMsg, 'warning');
                return;
            }
            existing.qty += 1;
        } else {
            this.cart.push({
                type,
                service_id: null,
                product_id: prod.id,
                name_en: prod.name_en,
                name_km: prod.name_km,
                price_usd: priceUsd,
                price_khr: priceKhr,
                qty: 1
            });
        }

        this.renderCart();

        // Offer technician installation only for a saved customer with a real vehicle.
        // Walk-in product sales stay a normal product-only transaction.
        const customer = this.currentCustomer;
        const canOfferInstall = this.hasRegisteredCustomer() &&
            !this.isWalkInGuestSelected() &&
            Number(customer?.vehicle_id || 0) > 0 &&
            String(customer?.plate || '').trim() !== '';
        if (!canOfferInstall) return;

        const installService = this.getInstallServiceForProduct(prod, catalog);
        if (!installService) return;

        const serviceAlreadyInCart = (this.cart || []).some(item =>
            ['service', 'repair'].includes(item.type) && Number(item.service_id) === Number(installService.id)
        );
        if (serviceAlreadyInCart || this._pendingInstallServicePrompts.has(Number(installService.id))) return;

        this._pendingInstallServicePrompts.add(Number(installService.id));
        try {
            let activeVisit = null;
            try {
                const visitResult = await PosApi.getActiveServiceVisit(customer.plate);
                activeVisit = visitResult?.visit || null;
            } catch (error) {
                this.showToastNotice('Product added. Could not check the current vehicle visit, so no service was added.', 'warning');
                return;
            }

            const serviceAlreadyOnVisit = (activeVisit?.order?.service_ids || []).some(id => Number(id) === Number(installService.id));
            if (serviceAlreadyOnVisit) return;

            const confirmed = await this.showAppConfirm(
                `Do you want the technician to install ${prod.name_en || 'this product'}?`,
                'Technician installation',
                { confirmLabel: 'Yes, add service', cancelLabel: 'No, product only' }
            );
            if (!confirmed) return;

            await this.addServiceToCart(Number(installService.id), { skipVisitPrompt: true });
        } finally {
            this._pendingInstallServicePrompts.delete(Number(installService.id));
        }
    }

    static updateCartQty(index, delta) {
        if (!this.cart[index]) return;
        const item = this.cart[index];
        if (delta > 0 && item.product_id) {
            const catalog = PosStorage.getCatalog();
            const prod = (catalog?.products || []).find(p => p.id === item.product_id);
            const stockQty = parseInt(prod?.stock_qty !== undefined ? prod.stock_qty : 99);
            if (item.qty + delta > stockQty) {
                const limitMsg = (I18nManager.t('stockLimitReached') || 'Stock limit reached (only {n} available in stock)').replace('{n}', stockQty);
                this.showToastNotice(limitMsg, 'warning');
                return;
            }
        }
        item.qty += delta;
        if (item.qty <= 0) {
            this.cart.splice(index, 1);
        }
        this.renderCart();
    }

    static removeCartItem(index) {
        this.cart.splice(index, 1);
        if (!this.cartContainsServices()) this.visitAddContext = null;
        this.renderCart();
    }

    static clearCart() {
        this.cart = [];
        this.visitAddContext = null;
        this.isLongWaitBannerDismissed = false;
        const longWaitBanner = document.getElementById('cartLongWaitBanner');
        if (longWaitBanner) longWaitBanner.style.display = 'none';
        this.currentAppointmentId = null;
        this.currentDiscount = { type: 'none', value: 0 };
        this.pointsApplied = false;
        this.pointsToRedeem = 0;
        this.pointsDiscountUsd = 0;
        this.loyaltyRewardGiven = null;
        this.loyaltyRewardActionChosen = false;
        this.activeLoyaltyReward = null;
        this.activeUpsellOffer = null;
        this._currentUpsellModalOpen = false;
        if (this._dismissedUpsellIds) this._dismissedUpsellIds.clear();
        document.getElementById('cartLoyaltyRewardBanner')?.setAttribute('style', 'display: none;');
        document.getElementById('cartLoyaltyRewardStatusBadge')?.setAttribute('style', 'display: none;');
        document.querySelectorAll('.disc-btn').forEach(b => b.classList.remove('active'));
        document.querySelector('.disc-btn[data-disc="0"]')?.classList.add('active');
        const orderIdEl = document.getElementById('gotposOrderIdDisplay');
        if (orderIdEl) {
            orderIdEl.setAttribute('data-i18n', 'newOrder');
            orderIdEl.textContent = (window.I18nManager && typeof window.I18nManager.t === 'function')
                ? window.I18nManager.t('newOrder')
                : 'New Order';
        }
        this.renderCart();
    }

    static setDiscount(discString) {
        if (discString === '0') {
            this.currentDiscount = { type: 'none', value: 0 };
        } else if (discString.endsWith('%')) {
            this.currentDiscount = { type: 'percent', value: parseFloat(discString) };
        } else if (discString.startsWith('$')) {
            this.currentDiscount = { type: 'fixed', value: parseFloat(discString.replace('$', '')) };
        }
        this.renderCart();
    }

    // ========================================================
    // BILLING HISTORY POPUP MODAL (Matches User Reference Design)
    // ========================================================
    static billingHistoryOrders = [];
    static billingHistoryFilter = {
        search: '',
        method: 'all',
        page: 1,
        pageSize: 9
    };

    static async openBillingHistoryModal() {
        const modal = document.getElementById('modalBillingHistory');
        if (!modal) return;

        this.billingHistoryFilter.search = '';
        this.billingHistoryFilter.method = 'all';
        this.billingHistoryFilter.page = 1;
        this.billingHistoryFilter.pageSize = 9;

        const searchInp = document.getElementById('billingHistorySearchInput');
        if (searchInp) searchInp.value = '';

        document.querySelectorAll('.billing-filter-item').forEach(b => {
            if (b.getAttribute('data-method') === 'all') b.classList.add('active');
            else b.classList.remove('active');
        });

        const dropdown = document.getElementById('billingFilterDropdown');
        if (dropdown) dropdown.style.display = 'none';

        modal.classList.add('open');

        const tbody = document.getElementById('billingHistoryTableBody');
        if (tbody) {
            tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 2.5rem; color: #94a3b8;"><i class="fa-solid fa-spinner fa-spin"></i> Loading invoices...</td></tr>`;
        }

        try {
            const todayStr = new Date().toISOString().substring(0, 10);
            const res = await PosApi.getTodayOrders('', todayStr);
            if (res && res.success && Array.isArray(res.orders)) {
                this.billingHistoryOrders = res.orders;
            } else {
                throw new Error(res?.message || 'Failed to fetch orders');
            }
        } catch (e) {
            console.warn('Could not load orders from API for billing history modal, using local fallback', e);
            this.billingHistoryOrders = PosStorage.getSyncedOrders() || [];
        }

        this.renderBillingHistoryTable();
    }

    static closeBillingHistoryModal() {
        const modal = document.getElementById('modalBillingHistory');
        if (modal) modal.classList.remove('open');
        const dropdown = document.getElementById('billingFilterDropdown');
        if (dropdown) dropdown.style.display = 'none';
    }

    static toggleBillingHistoryFilterMenu() {
        const dropdown = document.getElementById('billingFilterDropdown');
        if (!dropdown) return;
        dropdown.style.display = (dropdown.style.display === 'none' || !dropdown.style.display) ? 'block' : 'none';
    }

    static setBillingHistoryMethodFilter(method) {
        this.billingHistoryFilter.method = method || 'all';
        this.billingHistoryFilter.page = 1;

        document.querySelectorAll('.billing-filter-item').forEach(b => {
            if (b.getAttribute('data-method') === method) b.classList.add('active');
            else b.classList.remove('active');
        });

        const dropdown = document.getElementById('billingFilterDropdown');
        if (dropdown) dropdown.style.display = 'none';

        this.renderBillingHistoryTable();
    }

    static handleBillingHistorySearch(query) {
        this.billingHistoryFilter.search = (query || '').trim().toLowerCase();
        this.billingHistoryFilter.page = 1;
        this.renderBillingHistoryTable();
    }

    static goToBillingHistoryPage(pageNum) {
        this.billingHistoryFilter.page = pageNum;
        this.renderBillingHistoryTable();
    }

    static toggleSelectAllBilling(checked) {
        const cbs = document.querySelectorAll('#billingHistoryTableBody .billing-checkbox');
        cbs.forEach(cb => { cb.checked = checked; });
    }

    static renderBillingHistoryTable() {
        const tbody = document.getElementById('billingHistoryTableBody');
        const infoEl = document.getElementById('billingHistoryFooterInfo');
        const paginationEl = document.getElementById('billingHistoryPagination');
        if (!tbody) return;

        let list = this.billingHistoryOrders || [];

        // Apply Search filter
        const s = this.billingHistoryFilter.search;
        if (s) {
            list = list.filter(ord => {
                const num = (ord.order_number || '').toLowerCase();
                const cust = (ord.customer_name || '').toLowerCase();
                const plate = (ord.plate_number || '').toLowerCase();
                const total = (ord.total_usd ? ord.total_usd.toString() : '');
                return num.includes(s) || cust.includes(s) || plate.includes(s) || total.includes(s);
            });
        }

        // Apply Payment Method filter
        const m = this.billingHistoryFilter.method;
        if (m && m !== 'all') {
            list = list.filter(ord => {
                const meth = (ord.payment_method || 'cash').toLowerCase();
                return meth.includes(m);
            });
        }

        const totalCount = list.length;
        const pageSize = this.billingHistoryFilter.pageSize || 9;
        const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
        if (this.billingHistoryFilter.page > totalPages) {
            this.billingHistoryFilter.page = totalPages;
        }
        const currentPage = Math.max(1, this.billingHistoryFilter.page);

        if (totalCount === 0) {
            const noMsg = (window.I18nManager && typeof window.I18nManager.t === 'function')
                ? window.I18nManager.t('noInvoicesFound')
                : 'No invoices found matching your search';
            tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 2.5rem; color: #94a3b8;">${noMsg}</td></tr>`;
            if (infoEl) infoEl.textContent = 'Showing 0 Results';
            if (paginationEl) paginationEl.innerHTML = '';
            return;
        }

        const startIdx = (currentPage - 1) * pageSize;
        const pageItems = list.slice(startIdx, startIdx + pageSize);

        let html = '';
        pageItems.forEach(ord => {
            const num = ord.order_number || `#${ord.id || ''}`;
            const cust = this.formatCustomerName(ord.customer_name) || 'Walk-in Guest';
            const plate = (ord.plate_number || '').trim();
            const rawMethod = (ord.payment_method || 'cash').toLowerCase();
            let methodLabel = 'Cash';
            if (rawMethod === 'cash') methodLabel = 'Cash';
            else if (rawMethod === 'aba') methodLabel = 'ABA';
            else if (rawMethod === 'card') methodLabel = 'Card';
            else if (rawMethod === 'khqr') methodLabel = 'KHQR';
            else if (rawMethod === 'bank') methodLabel = 'Bank';
            else methodLabel = rawMethod.charAt(0).toUpperCase() + rawMethod.slice(1);

            // Format date & time e.g. "16 Nov 2026  10:45 AM"
            let dtStr = ord.created_at || ord.paid_at || '';
            let formattedDt = dtStr;
            try {
                if (dtStr) {
                    const d = new Date(dtStr.replace(' ', 'T'));
                    if (!isNaN(d.getTime())) {
                        const day = d.getDate();
                        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                        const month = months[d.getMonth()];
                        const year = d.getFullYear();
                        let hours = d.getHours();
                        const minutes = d.getMinutes().toString().padStart(2, '0');
                        const ampm = hours >= 12 ? 'PM' : 'AM';
                        hours = hours % 12;
                        hours = hours ? hours : 12;
                        formattedDt = `${day} ${month} ${year}  ${hours}:${minutes} ${ampm}`;
                    }
                }
            } catch (e) {}

            const amountNum = parseFloat(ord.total_usd || ord.total_amount || 0);

            html += `
                <tr>
                    <td style="text-align: center;">
                        <input type="checkbox" class="billing-checkbox" data-order-number="${this.escapeHtml(num)}">
                    </td>
                    <td>
                        <div class="billing-inv-number">#${this.escapeHtml(num)}</div>
                    </td>
                    <td>
                        <div class="billing-cust-name">${this.escapeHtml(cust)}</div>
                        ${plate && !/^(walk[\s\-_]?in|none|n\/a|-)$/i.test(plate) ? `<div class="billing-cust-sub">${this.escapeHtml(plate)}</div>` : ''}
                    </td>
                    <td>
                        <div class="billing-pay-method">${this.escapeHtml(methodLabel)}</div>
                    </td>
                    <td>
                        <div class="billing-datetime">${this.escapeHtml(formattedDt)}</div>
                    </td>
                    <td class="billing-amount">
                        $${amountNum.toFixed(2)}
                    </td>
                    <td class="billing-action-cell">
                        <button type="button" class="btn-billing-dots" onclick="PosApp.reprintReceipt('${this.escapeHtml(num)}')" title="Reprint Receipt">
                            <i class="fa-solid fa-ellipsis-vertical"></i>
                        </button>
                    </td>
                </tr>
            `;
        });
        tbody.innerHTML = html;

        // Render Footer Info
        const displayStart = startIdx + 1;
        const displayEnd = Math.min(startIdx + pageSize, totalCount);
        if (infoEl) {
            infoEl.textContent = `Showing ${displayStart}-${displayEnd} of ${totalCount} Results`;
        }

        // Render Pagination Controls
        if (paginationEl) {
            let pagHtml = '';
            const prevDisabled = currentPage <= 1 ? 'disabled' : '';
            pagHtml += `<button type="button" class="btn-billing-page" ${prevDisabled} onclick="PosApp.goToBillingHistoryPage(${currentPage - 1})">&lt; Previous</button>`;

            for (let i = 1; i <= totalPages; i++) {
                if (totalPages > 6) {
                    if (i !== 1 && i !== totalPages && Math.abs(i - currentPage) > 1) {
                        if (i === 2 || i === totalPages - 1) pagHtml += `<span style="padding: 0 4px; color: #94a3b8;">...</span>`;
                        continue;
                    }
                }
                const activeCls = i === currentPage ? 'active' : '';
                pagHtml += `<button type="button" class="btn-billing-page ${activeCls}" onclick="PosApp.goToBillingHistoryPage(${i})">${i}</button>`;
            }

            const nextDisabled = currentPage >= totalPages ? 'disabled' : '';
            pagHtml += `<button type="button" class="btn-billing-page ${nextDisabled} onclick="PosApp.goToBillingHistoryPage(${currentPage + 1})">Next &gt;</button>`;

            paginationEl.innerHTML = pagHtml;
        }
    }

    // ========================================================
    // LIVE BAY & QUEUE COCKPIT POPUP MODAL METHODS
    // ========================================================
    static async openQueueModal() {
        const modal = document.getElementById('modalQueue');
        if (!modal) return;
        modal.classList.add('open');
        await this.refreshQueueModal();
    }

    static closeQueueModal() {
        const modal = document.getElementById('modalQueue');
        if (modal) modal.classList.remove('open');
    }

    static openFullQueueFromModal() {
        this.closeQueueModal();
        this.switchView('queue');
    }

    static async openChooseBayFromModal(orderId, plateNumber) {
        if (!this.currentBaysData || !this.currentBaysData.bays) {
            await this.fetchBaysAndQueue();
        }
        await this.openChooseBayModal(orderId, plateNumber);
    }

    static async handleAssignBayOneTapFromModal(bayId, orderId, plate, bayName, triggerButton = null) {
        await this.handleAssignBayOneTap(bayId, orderId, plate, bayName, triggerButton);
        const modal = document.getElementById('modalQueue');
        if (modal && modal.classList.contains('open')) {
            await this.refreshQueueModal();
        }
    }

    static async refreshQueueModal() {
        const baysGrid = document.getElementById('modalBaysGrid');
        const tbody = document.getElementById('modalQueueTableBody');
        const summaryText = document.getElementById('modalQueueSummaryText');
        const countBadge = document.getElementById('modalQueueCountBadge');
        const capacitySummary = document.getElementById('modalBaysCapacitySummary');

        if (baysGrid) {
            baysGrid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: 1.2rem; color: #94a3b8;"><i class="fa-solid fa-spinner fa-spin"></i> Loading bays...</div>';
        }
        if (tbody) {
            tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; padding: 2rem; color: #94a3b8;"><i class="fa-solid fa-spinner fa-spin"></i> Loading waiting queue...</td></tr>';
        }

        try {
            const res = await PosApi.getBaysAndQueue();
            if (res && res.success) {
                this.currentBaysData = res;
                const bays = res.bays || [];
                const washQ = res.wash_queue || [];
                const techQ = res.technical_queue || [];
                // Mixed orders are intentionally eligible for both wash and
                // technical bays before work starts. Keep that dual eligibility
                // for bay matching, but list each order only once in the queue.
                const queueRowsByOrder = new Map();
                [...washQ, ...techQ].forEach((item, index) => {
                    const orderKey = Number(item.order_id || item.id || 0) > 0
                        ? `order:${Number(item.order_id || item.id)}`
                        : (item.order_number ? `number:${item.order_number}` : `row:${index}:${item.plate_number || ''}`);
                    if (!queueRowsByOrder.has(orderKey)) queueRowsByOrder.set(orderKey, item);
                });
                const allQueue = [...queueRowsByOrder.values()];
                const totalWaiting = res.total_waiting ?? washQ.length;

                if (countBadge) countBadge.textContent = totalWaiting;

                // Bay Statistics
                const freeBays = bays.filter(b => b.status === 'free').length;
                const busyBays = bays.filter(b => b.status !== 'free').length;

                if (capacitySummary) {
                    capacitySummary.innerHTML = `<i class="fa-solid fa-circle-check text-success"></i> <span><strong>${freeBays}</strong> Free &bull; <strong>${busyBays}</strong> In Service</span>`;
                }

                if (summaryText) {
                    const template = (window.I18nManager && typeof window.I18nManager.t === 'function')
                        ? window.I18nManager.t('baysFreeSummary')
                        : '{free} Bays Free • {waiting} Vehicles Waiting';
                    summaryText.textContent = template.replace('{free}', freeBays).replace('{waiting}', totalWaiting);
                }

                // Render Bays Grid (4 Bays) with Skill/Type Matching Candidates
                let bayHtml = '';
                bays.forEach(bay => {
                    const isFree = (bay.status === 'free');
                    const skill = bay.skill_tag || '';
                    const isOil = (bay.bay_type === 'oil' || bay.bay_type === 'oil_change' || skill === 'oil_only');
                    const isWash = (bay.bay_type === 'wash' || skill === 'wash_only' || (!isOil && skill !== 'wash_and_oil' && skill !== 'all'));
                    const isHybrid = (skill === 'wash_and_oil' || skill === 'all');
                    const bayName = bay.bay_name || `Bay ${bay.bay_number || bay.id}`;
                    const typeLabel = isOil ? 'Oil / Tech' : (isHybrid ? 'Wash & Oil' : 'Wash Bay');

                    const freeLabel = (window.I18nManager && typeof window.I18nManager.t === 'function')
                        ? window.I18nManager.t('free')
                        : 'FREE';
                    const inUseLabel = (window.I18nManager && typeof window.I18nManager.t === 'function')
                        ? window.I18nManager.t('busy')
                        : 'IN USE';

                    // Skill-matching queue candidate: techQ for oil/tech bays, washQ for wash bays, allQueue for hybrid bays
                    const candidateQueue = isOil ? techQ : (isWash ? washQ : allQueue);
                    const nextWaitingCar = candidateQueue.find(q => (!q.bay_id || q.bay_id == 0) && (q.status === 'waiting' || !q.status || q.status === 'pending')) || null;

                    let freeActionHtml = '';
                    if (isFree) {
                        if (nextWaitingCar) {
                            const nextPlate = (nextWaitingCar.plate_number || 'Next').trim();
                            const nextOrderId = nextWaitingCar.order_id || nextWaitingCar.id;
                            freeActionHtml = `
                                <button type="button" class="btn btn-success btn-sm btn-bay-onetap-assign"
                                    style="margin-top: 6px; padding: 4px 8px; font-size: 0.73rem; font-weight: 700; width: 100%; border-radius: 6px; background: #16a34a; border-color: #16a34a; color: #ffffff; display: flex; align-items: center; justify-content: center; gap: 5px; cursor: pointer; transition: all 0.15s ease;"
                                    title="Assign next waiting vehicle (${this.escapeHtml(nextPlate)}) to ${this.escapeHtml(bayName)}"
                                    onclick="event.stopPropagation(); PosApp.handleAssignBayOneTapFromModal(${bay.id}, ${nextOrderId}, '${this.escapeHtml(nextPlate)}', '${this.escapeHtml(bayName)}', event.currentTarget)">
                                    <i class="fa-solid fa-play" style="font-size: 0.65rem;"></i>
                                    <span>Assign: <strong>${this.escapeHtml(nextPlate)}</strong></span>
                                </button>
                            `;
                        } else {
                            freeActionHtml = `<div class="modal-bay-detail" style="color: #16a34a; font-weight: 600; margin-top: 4px;"><i class="fa-solid fa-check"></i> Clean &amp; Ready</div>`;
                        }
                    }

                    bayHtml += `
                        <div class="modal-bay-card ${isFree ? 'is-free' : 'is-busy'}">
                            <div class="modal-bay-header">
                                <span class="modal-bay-num">${this.escapeHtml(bayName)}</span>
                                <span class="modal-bay-pill ${isFree ? 'free' : 'busy'}">${isFree ? freeLabel : inUseLabel}</span>
                            </div>
                            <div class="modal-bay-body">
                                ${isFree ? `
                                    <div style="color: #16a34a; font-weight: 700; font-size: 0.8rem; display: flex; align-items: center; gap: 4px;">
                                        <i class="fa-solid fa-circle-check"></i> <span>Ready</span>
                                    </div>
                                    <div class="modal-bay-detail">${typeLabel} Available</div>
                                    ${freeActionHtml}
                                ` : `
                                    <div class="modal-bay-plate">${this.escapeHtml(bay.plate_number || 'Vehicle')}</div>
                                    <div class="modal-bay-detail">${this.escapeHtml(bay.customer_name || 'Walk-in')} &bull; ${bay.in_bay_minutes || 0}m</div>
                                `}
                            </div>
                        </div>
                    `;
                });
                if (baysGrid) baysGrid.innerHTML = bayHtml;

                // Render Queue Table
                if (allQueue.length === 0) {
                    const noMsg = (window.I18nManager && typeof window.I18nManager.t === 'function')
                        ? window.I18nManager.t('noVehiclesInQueue')
                        : 'No vehicles waiting in queue right now';
                    if (tbody) {
                        tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 2.2rem; color: #94a3b8;"><i class="fa-solid fa-car-side" style="margin-right: 6px; font-size: 1.1rem;"></i> ${noMsg}</td></tr>`;
                    }
                } else {
                    let qHtml = '';
                    allQueue.forEach((item, idx) => {
                        const posLabel = item.position_label || (idx === 0 ? '1st (Next)' : (idx === 1 ? '2nd' : `${idx + 1}th`));
                        const plate = (item.plate_number || 'Walk-in').trim();
                        const cust = this.formatCustomerName(item.customer_name) || 'Walk-in Guest';
                        const svc = item.service_names || item.services || 'Standard Wash';
                        const st = item.status || 'waiting';
                        const isWaiting = (!item.bay_id || item.bay_id == 0) && (st === 'waiting' || st === 'pending' || !st);

                        let statusBadge = '<span class="status-badge waiting"><i class="fa-solid fa-clock"></i> Waiting</span>';
                        if (st === 'in_progress' || st === 'in_wash') {
                            const bayLabel = item.bay_name ? ` (${item.bay_name})` : '';
                            statusBadge = `<span class="status-badge in-progress"><i class="fa-solid fa-shower"></i> In Wash${bayLabel}</span>`;
                        } else if (st === 'qc' || st === 'ready') {
                            statusBadge = '<span class="status-badge paid"><i class="fa-solid fa-circle-check"></i> Ready</span>';
                        }

                        let actionBtnHtml = '';
                        if (isWaiting) {
                            actionBtnHtml = `
                                <button type="button" class="btn btn-primary btn-sm btn-modal-assign-bay"
                                    style="font-size: 0.76rem; font-weight: 700; padding: 4px 10px; background: #0284c7; border-color: #0284c7; color: #ffffff; border-radius: 6px; display: inline-flex; align-items: center; gap: 5px; cursor: pointer;"
                                    title="Assign ${this.escapeHtml(plate)} to a bay"
                                    onclick="PosApp.openChooseBayFromModal(${item.order_id || item.id}, '${this.escapeHtml(plate)}')">
                                    <i class="fa-solid fa-warehouse"></i> <span>Assign Bay</span>
                                </button>
                            `;
                        } else {
                            actionBtnHtml = `
                                <button type="button" class="btn btn-outline btn-sm"
                                    style="font-size: 0.75rem; padding: 4px 9px; border-radius: 6px; display: inline-flex; align-items: center; gap: 4px;"
                                    onclick="PosApp.openFullQueueFromModal()">
                                    <i class="fa-solid fa-sliders"></i> <span>Manage</span>
                                </button>
                            `;
                        }

                        qHtml += `
                            <tr>
                                <td><span style="font-weight: 800; font-size: 0.8rem; color: #0284c7;">${posLabel}</span></td>
                                <td><span class="plate-pill"><i class="fa-solid fa-car-side" style="font-size: 0.72rem; opacity: 0.75; margin-right: 4px;"></i> ${this.escapeHtml(plate)}</span></td>
                                <td><div style="font-weight: 650; font-size: 0.85rem;">${this.escapeHtml(cust)}</div></td>
                                <td><div title="${this.escapeHtml(svc)}" style="font-size: 0.82rem; color: #475569; max-width: 220px; white-space: normal; overflow-wrap: anywhere;">${this.escapeHtml(svc)}</div></td>
                                <td>${statusBadge}</td>
                                <td style="text-align: right;">
                                    ${actionBtnHtml}
                                </td>
                            </tr>
                        `;
                    });
                    if (tbody) tbody.innerHTML = qHtml;
                }
            } else {
                throw new Error(res?.message || 'Failed to fetch queue');
            }
        } catch (e) {
            console.warn('Queue modal fetch error:', e);
            if (baysGrid) baysGrid.innerHTML = '<div style="grid-column: 1/-1; text-align: center; padding: 1.2rem; color: #ef4444;"><i class="fa-solid fa-triangle-exclamation"></i> Failed to fetch live bays</div>';
            if (tbody) tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; padding: 2rem; color: #ef4444;"><i class="fa-solid fa-triangle-exclamation"></i> Failed to load waiting queue</td></tr>';
        }
    }

    // ========================================================
    // APPOINTMENTS & SCHEDULE POPUP MODAL METHODS
    // ========================================================
    static modalApptState = {
        date: new Date().toISOString().split('T')[0],
        search: '',
        appointments: []
    };

    static formatSlotTime(timeStr) {
        if (!timeStr) return '--:--';
        try {
            const parts = timeStr.split(':');
            if (parts.length >= 2) {
                let h = parseInt(parts[0], 10);
                const m = parts[1];
                const ampm = h >= 12 ? 'PM' : 'AM';
                h = h % 12;
                h = h ? h : 12;
                return `${h}:${m} ${ampm}`;
            }
        } catch (e) {}
        return timeStr.slice(0, 5);
    }

    static async openAppointmentModal() {
        const modal = document.getElementById('modalAppointment');
        if (!modal) return;
        modal.classList.add('open');

        // Set default date to today
        const todayStr = new Date().toISOString().split('T')[0];
        this.modalApptState.date = todayStr;
        this.modalApptState.search = '';

        const dateInput = document.getElementById('modalApptViewDate');
        if (dateInput) dateInput.value = todayStr;

        const searchInput = document.getElementById('modalApptSearchInput');
        if (searchInput) searchInput.value = '';

        const drawer = document.getElementById('modalApptBookingDrawer');
        if (drawer) drawer.style.display = 'none';

        // Set pills
        document.getElementById('btnModalApptToday')?.classList.add('active');
        document.getElementById('btnModalApptTomorrow')?.classList.remove('active');

        // Populate services in drawer
        this.populateModalApptServices();

        await this.refreshAppointmentModal();
    }

    static closeAppointmentModal() {
        const modal = document.getElementById('modalAppointment');
        if (modal) modal.classList.remove('open');
        const drawer = document.getElementById('modalApptBookingDrawer');
        if (drawer) drawer.style.display = 'none';
    }

    static openFullAppointmentsFromModal() {
        this.closeAppointmentModal();
    }

    static async setModalApptDate(which) {
        let targetDate = new Date();
        if (which === 'tomorrow') {
            targetDate.setDate(targetDate.getDate() + 1);
            document.getElementById('btnModalApptTomorrow')?.classList.add('active');
            document.getElementById('btnModalApptToday')?.classList.remove('active');
        } else {
            document.getElementById('btnModalApptToday')?.classList.add('active');
            document.getElementById('btnModalApptTomorrow')?.classList.remove('active');
        }
        const dateStr = targetDate.toISOString().split('T')[0];
        this.modalApptState.date = dateStr;
        const dateInput = document.getElementById('modalApptViewDate');
        if (dateInput) dateInput.value = dateStr;

        await this.refreshAppointmentModal();
    }

    static async handleModalApptDateChange(newDate) {
        if (!newDate) return;
        this.modalApptState.date = newDate;

        const todayStr = new Date().toISOString().split('T')[0];
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        const tomStr = tomorrow.toISOString().split('T')[0];

        document.getElementById('btnModalApptToday')?.classList.toggle('active', newDate === todayStr);
        document.getElementById('btnModalApptTomorrow')?.classList.toggle('active', newDate === tomStr);

        await this.refreshAppointmentModal();
    }

    static handleModalApptSearch(query) {
        this.modalApptState.search = (query || '').trim().toLowerCase();
        this.renderModalAppointmentTable();
    }

    static async refreshAppointmentModal() {
        const tbody = document.getElementById('modalAppointmentTableBody');
        const summaryText = document.getElementById('modalApptSummaryText');

        if (tbody) {
            tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; padding: 2rem; color: #94a3b8;"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Loading appointments...</td></tr>';
        }

        try {
            const date = this.modalApptState.date || new Date().toISOString().split('T')[0];
            const res = await PosApi.getAppointments(date);
            const appts = (res && res.success && Array.isArray(res.appointments)) ? res.appointments : [];
            this.modalApptState.appointments = appts;
            this.renderModalAppointmentTable();
        } catch (e) {
            console.warn('Failed to load appointments for modal:', e);
            if (tbody) {
                tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; padding: 2rem; color: #ef4444;"><i class="fa-solid fa-triangle-exclamation mr-1"></i> Failed to load appointments.</td></tr>';
            }
        }
    }

    static renderModalAppointmentTable() {
        const tbody = document.getElementById('modalAppointmentTableBody');
        const summaryText = document.getElementById('modalApptSummaryText');
        if (!tbody) return;

        const appts = this.modalApptState.appointments || [];
        const search = this.modalApptState.search;

        let filtered = appts;
        if (search) {
            filtered = appts.filter(a => {
                const name = (a.customer_name || '').toLowerCase();
                const plate = (a.plate_number || '').toLowerCase();
                const phone = (a.customer_phone || '').toLowerCase();
                const svc = (a.service_name || '').toLowerCase();
                return name.includes(search) || plate.includes(search) || phone.includes(search) || svc.includes(search);
            });
        }

        const totalCount = appts.length;
        const arrivedCount = appts.filter(a => a.status === 'arrived' || a.status === 'in_progress' || a.status === 'completed').length;

        if (summaryText) {
            const tmpl = (window.I18nManager && typeof window.I18nManager.t === 'function')
                ? window.I18nManager.t('apptsScheduledSummary')
                : '{total} Scheduled • {arrived} Checked In';
            summaryText.textContent = tmpl.replace('{total}', totalCount).replace('{arrived}', arrivedCount);
        }

        if (filtered.length === 0) {
            const noMsg = search
                ? `No appointments matching "${this.escapeHtml(search)}"`
                : ((window.I18nManager && typeof window.I18nManager.t === 'function')
                    ? window.I18nManager.t('noApptsForDate')
                    : 'No appointments scheduled for this date');
            tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 2.2rem; color: #94a3b8;"><i class="fa-solid fa-calendar-xmark mr-1" style="font-size: 1.1rem;"></i> ${noMsg}</td></tr>`;
            return;
        }

        let html = '';
        filtered.forEach(appt => {
            const timeFormatted = this.formatSlotTime(appt.start_time || appt.appointment_time || '');
            const plate = (appt.plate_number || 'Walk-in').trim();
            const cust = this.formatCustomerName(appt.customer_name) || 'Walk-in Guest';
            const phone = (appt.customer_phone || '').trim();
            const svc = appt.service_name || 'Car Wash';
            const price = parseFloat(appt.service_price || 0);
            const isArrived = (appt.status === 'arrived' || appt.status === 'in_progress' || appt.status === 'completed');

            let statusBadge = '<span class="status-badge waiting"><i class="fa-solid fa-clock"></i> Booked</span>';
            if (appt.status === 'arrived') {
                statusBadge = '<span class="status-badge paid"><i class="fa-solid fa-check"></i> Arrived</span>';
            } else if (appt.status === 'in_progress' || appt.status === 'in_wash') {
                statusBadge = '<span class="status-badge in-progress"><i class="fa-solid fa-shower"></i> In Wash</span>';
            } else if (appt.status === 'completed') {
                statusBadge = '<span class="status-badge paid"><i class="fa-solid fa-circle-check"></i> Completed</span>';
            }

            const checkInBtnLabel = (window.I18nManager && typeof window.I18nManager.t === 'function')
                ? window.I18nManager.t('checkInAndCart')
                : 'Check-in & Cart';

            let actionHtml = '';
            if (!isArrived) {
                actionHtml = `
                    <button type="button" class="btn btn-primary btn-sm btn-appt-load-cart"
                        onclick="PosApp.handleApptCheckInFromModal(${appt.id})"
                        style="font-size: 0.75rem; padding: 4px 10px; border-radius: 6px; display: inline-flex; align-items: center; gap: 4px;">
                        <i class="fa-solid fa-flag-checkered"></i> <span>${checkInBtnLabel}</span>
                    </button>
                `;
            } else {
                actionHtml = `
                    <button type="button" class="btn btn-outline btn-sm"
                        onclick="PosApp.closeAppointmentModal(); PosApp.openQueueModal();"
                        style="font-size: 0.75rem; padding: 4px 8px; border-radius: 6px;">
                        <i class="fa-solid fa-warehouse"></i> <span>View Queue</span>
                    </button>
                `;
            }

            html += `
                <tr>
                    <td><div style="font-weight: 700; color: #0f172a; font-size: 0.85rem;"><i class="fa-regular fa-clock" style="color: #64748b; font-size: 0.78rem; margin-right: 4px;"></i>${timeFormatted}</div></td>
                    <td><span class="plate-pill"><i class="fa-solid fa-car-side" style="font-size: 0.72rem; opacity: 0.75; margin-right: 4px;"></i>${this.escapeHtml(plate)}</span></td>
                    <td>
                        <div style="font-weight: 650; font-size: 0.85rem;">${this.escapeHtml(cust)}</div>
                        ${phone ? `<div style="font-size: 0.75rem; color: #64748b;"><i class="fa-solid fa-phone" style="font-size: 0.68rem; margin-right: 3px;"></i>${this.escapeHtml(phone)}</div>` : ''}
                    </td>
                    <td>
                        <div style="font-size: 0.82rem; color: #1e293b; font-weight: 600;">${this.escapeHtml(svc)}</div>
                        ${price > 0 ? `<div style="font-size: 0.75rem; color: #059669;">$${price.toFixed(2)}</div>` : ''}
                    </td>
                    <td>${statusBadge}</td>
                    <td style="text-align: right;">${actionHtml}</td>
                </tr>
            `;
        });
        tbody.innerHTML = html;
    }

    static async handleApptCheckInFromModal(apptId) {
        await this.handleAppointmentArrived(apptId);
        await this.refreshAppointmentModal();
    }

    static populateModalApptServices() {
        const select = document.getElementById('modalApptService');
        if (!select) return;

        const catalog = PosStorage.getCatalog();
        const services = catalog?.services || [];
        const isKm = (window.I18nManager && typeof window.I18nManager.getLang === 'function') ? (window.I18nManager.getLang() === 'km') : false;

        const currentVal = select.value;
        select.innerHTML = '<option value="">' + (isKm ? '-- ជ្រើសរើសសេវាកម្ម --' : '-- Choose Service --') + '</option>';
        services.forEach(svc => {
            const opt = document.createElement('option');
            opt.value = svc.id;
            const name = isKm ? (svc.name_km || svc.name_en || 'សេវាកម្ម') : (svc.name_en || svc.name_km || 'Service');
            const price = parseFloat(svc.price_usd || svc.base_price || 0);
            const priceText = price > 0 ? ` ($${price.toFixed(2)})` : '';
            opt.textContent = `${name}${priceText}`;
            select.appendChild(opt);
        });

        if (currentVal && select.querySelector(`option[value="${currentVal}"]`)) {
            select.value = currentVal;
        } else if (services.length > 0) {
            select.value = services[0].id;
        }
    }

    static async toggleModalApptBookingForm(show) {
        const drawer = document.getElementById('modalApptBookingDrawer');
        if (!drawer) return;

        const isCurrentlyHidden = (drawer.style.display === 'none' || !drawer.style.display);
        const shouldShow = (typeof show === 'boolean') ? show : isCurrentlyHidden;

        if (shouldShow) {
            drawer.style.display = 'block';
            this.populateModalApptServices();

            const dateInp = document.getElementById('modalApptBookDate');
            if (dateInp) {
                dateInp.value = this.modalApptState.date || new Date().toISOString().split('T')[0];
            }

            // Auto-fill from active cart if customer or vehicle is selected
            if (this.currentCustomer) {
                const nameInp = document.getElementById('modalApptCustName');
                const phoneInp = document.getElementById('modalApptCustPhone');
                const plateInp = document.getElementById('modalApptPlate');
                if (nameInp && !nameInp.value && this.currentCustomer.name && this.currentCustomer.name !== 'Walk-in Guest') {
                    nameInp.value = this.currentCustomer.name;
                }
                if (phoneInp && !phoneInp.value && this.currentCustomer.phone) {
                    phoneInp.value = this.currentCustomer.phone;
                }
                if (plateInp && !plateInp.value && this.currentCustomer.plate) {
                    plateInp.value = this.currentCustomer.plate;
                }
            }

            await this.loadModalApptSlots();
        } else {
            drawer.style.display = 'none';
        }
    }

    static async handleModalBookingDateChange(newDate) {
        if (!newDate) return;
        await this.loadModalApptSlots();
    }

    static async loadModalApptSlots() {
        const slotSelect = document.getElementById('modalApptSlot');
        const dateInp = document.getElementById('modalApptBookDate');
        const svcSelect = document.getElementById('modalApptService');
        if (!slotSelect) return;

        const date = dateInp?.value || this.modalApptState.date || new Date().toISOString().split('T')[0];
        const svcId = parseInt(svcSelect?.value || 0);

        slotSelect.innerHTML = '<option value="">Loading slots...</option>';

        try {
            const res = await PosApi.getAppointmentSlots(date, svcId);
            if (res && res.success && Array.isArray(res.slots)) {
                slotSelect.innerHTML = '';
                // Note: SmartQueueEngine returns is_free (boolean) and available_capacity (number)
                const freeSlots = res.slots.filter(s => (s.is_free !== false && (s.available_capacity === undefined || s.available_capacity > 0) && (s.available === undefined || s.available)));
                if (freeSlots.length === 0) {
                    slotSelect.innerHTML = '<option value="">No free slots for this date</option>';
                    return;
                }
                freeSlots.forEach(s => {
                    const opt = document.createElement('option');
                    opt.value = s.time;
                    const capText = (s.available_capacity !== undefined) ? ` (${s.available_capacity} free)` : '';
                    opt.textContent = `${s.label || this.formatSlotTime(s.time)}${capText}`;
                    slotSelect.appendChild(opt);
                });
            } else {
                throw new Error(res?.message || 'Failed to load slots');
            }
        } catch (e) {
            console.warn('Slot load error:', e);
            slotSelect.innerHTML = '<option value="08:00:00">08:00 AM</option><option value="09:00:00">09:00 AM</option><option value="10:00:00">10:00 AM</option><option value="11:00:00">11:00 AM</option><option value="14:00:00">02:00 PM</option><option value="15:00:00">03:00 PM</option><option value="16:00:00">04:00 PM</option>';
        }
    }

    static async submitModalAppointment() {
        const nameInp = document.getElementById('modalApptCustName');
        const phoneInp = document.getElementById('modalApptCustPhone');
        const plateInp = document.getElementById('modalApptPlate');
        const svcSelect = document.getElementById('modalApptService');
        const dateInp = document.getElementById('modalApptBookDate');
        const slotSelect = document.getElementById('modalApptSlot');

        const customerName = (nameInp?.value || '').trim();
        const customerPhone = (phoneInp?.value || '').trim();
        const plateNumber = (plateInp?.value || '').trim().toUpperCase();
        const serviceId = parseInt(svcSelect?.value || 0);
        const date = dateInp?.value;
        const timeSlot = slotSelect?.value;

        if (!customerName) {
            this.showToastNotice('Please enter customer name', 'warning');
            nameInp?.focus();
            return;
        }
        if (!plateNumber) {
            this.showToastNotice('Please enter vehicle plate number', 'warning');
            plateInp?.focus();
            return;
        }
        if (!serviceId) {
            this.showToastNotice('Please select a service', 'warning');
            svcSelect?.focus();
            return;
        }
        if (!timeSlot) {
            this.showToastNotice('Please select an appointment time slot', 'warning');
            slotSelect?.focus();
            return;
        }

        try {
            const payload = {
                customer_name: customerName,
                customer_phone: customerPhone,
                plate_number: plateNumber,
                service_id: serviceId,
                appointment_date: date,
                appointment_time: timeSlot, // Required by api/pos/index.php
                start_time: timeSlot,       // Backward compatibility
                vehicle_type: 'small_car'
            };

            const res = await PosApi.createAppointment(payload);
            if (res && res.success) {
                this.showToastNotice(`Appointment booked for ${plateNumber}!`, 'success');
                this.playChimeSound();
                this.toggleModalApptBookingForm(false);
                if (nameInp) nameInp.value = '';
                if (phoneInp) phoneInp.value = '';
                if (plateInp) plateInp.value = '';

                // Switch modal view date to the booked date so the cashier immediately sees the new booking
                this.modalApptState.date = date;
                const viewDateInp = document.getElementById('modalApptViewDate');
                if (viewDateInp) viewDateInp.value = date;

                await this.refreshAppointmentModal();


            } else {
                throw new Error(res?.message || 'Failed to book appointment');
            }
        } catch (e) {
            console.error('Submit appointment error:', e);
            this.showToastNotice(e.message || 'Failed to book appointment', 'danger');
        }
    }

    // ========================================================
    // DISCOUNT POPUP MODAL METHODS
    // ========================================================
    static openDiscountModal() {
        if (!this.cart || this.cart.length === 0) {
            this.showToastNotice(I18nManager.t('cartEmptyForDiscount') || 'Please add items to cart first', 'warning');
            return;
        }

        const modal = document.getElementById('modalDiscount');
        if (!modal) return;

        this.clearDiscountModalAlert();

        const quickBtns = modal.querySelectorAll('.btn-modal-disc');
        const customInput = document.getElementById('discountCustomInput');
        const btnRemove = document.getElementById('btnRemoveDiscountModal');

        if (this.currentDiscount.type !== 'none' && this.currentDiscount.value > 0) {
            if (btnRemove) btnRemove.style.display = 'inline-flex';

            let matchedQuick = false;
            quickBtns.forEach(btn => {
                const disc = btn.getAttribute('data-disc');
                if (this.currentDiscount.type === 'percent' && disc === `${this.currentDiscount.value}%`) {
                    btn.classList.add('active');
                    matchedQuick = true;
                } else if (this.currentDiscount.type === 'fixed' && disc === `$${this.currentDiscount.value}`) {
                    btn.classList.add('active');
                    matchedQuick = true;
                } else {
                    btn.classList.remove('active');
                }
            });

            if (matchedQuick) {
                if (customInput) customInput.value = '';
            } else {
                quickBtns.forEach(b => b.classList.remove('active'));
                if (customInput) customInput.value = this.currentDiscount.value;
                this.setDiscountModalUnit(this.currentDiscount.type);
            }
        } else {
            if (btnRemove) btnRemove.style.display = 'none';
            quickBtns.forEach(b => {
                if (b.getAttribute('data-disc') === '0') b.classList.add('active');
                else b.classList.remove('active');
            });
            if (customInput) customInput.value = '';
            this.setDiscountModalUnit('percent');
        }

        this.updateDiscountModalPreview();
        modal.classList.add('open');

        setTimeout(() => {
            if (customInput && customInput.value) {
                customInput.focus();
                customInput.select();
            } else {
                const activeQuick = modal.querySelector('.btn-modal-disc.active');
                activeQuick?.focus();
            }
        }, 80);
    }

    static closeDiscountModal() {
        const modal = document.getElementById('modalDiscount');
        if (modal) {
            modal.classList.remove('open');
            this.clearDiscountModalAlert();
        }
    }

    static clearDiscountModalAlert() {
        const alertBox = document.getElementById('discountModalAlert');
        const alertMsg = document.getElementById('discountModalAlertMsg');
        if (alertBox) alertBox.style.display = 'none';
        if (alertMsg) alertMsg.textContent = '';
    }

    static showDiscountModalAlert(msg) {
        const alertBox = document.getElementById('discountModalAlert');
        const alertMsg = document.getElementById('discountModalAlertMsg');
        if (alertBox && alertMsg) {
            alertMsg.textContent = msg;
            alertBox.style.display = 'flex';
        }
    }

    static setDiscountModalUnit(unit) {
        const btnPercent = document.getElementById('btnDiscountUnitPercent');
        const btnFixed = document.getElementById('btnDiscountUnitFixed');
        const prefix = document.getElementById('discountInputPrefix');

        if (unit === 'fixed') {
            btnFixed?.classList.add('active');
            btnPercent?.classList.remove('active');
            if (prefix) prefix.textContent = '$';
        } else {
            btnPercent?.classList.add('active');
            btnFixed?.classList.remove('active');
            if (prefix) prefix.textContent = '%';
        }
        this.updateDiscountModalPreview();
    }

    static getDiscountModalState() {
        const customInput = document.getElementById('discountCustomInput');
        const customValStr = (customInput?.value || '').trim();
        const isCustom = customValStr !== '';

        if (isCustom) {
            const num = parseFloat(customValStr);
            const unitPercent = document.getElementById('btnDiscountUnitPercent')?.classList.contains('active');
            return {
                isCustom: true,
                type: unitPercent ? 'percent' : 'fixed',
                value: num,
                rawString: customValStr
            };
        } else {
            const activeQuick = document.querySelector('#modalDiscount .btn-modal-disc.active');
            const discAttr = activeQuick ? activeQuick.getAttribute('data-disc') : '0';
            if (discAttr === '0') {
                return { isCustom: false, type: 'none', value: 0, rawString: '0' };
            } else if (discAttr.endsWith('%')) {
                return { isCustom: false, type: 'percent', value: parseFloat(discAttr), rawString: discAttr };
            } else if (discAttr.startsWith('$')) {
                return { isCustom: false, type: 'fixed', value: parseFloat(discAttr.replace('$', '')), rawString: discAttr };
            }
            return { isCustom: false, type: 'none', value: 0, rawString: '0' };
        }
    }

    static updateDiscountModalPreview() {
        const exchangeRate = this.getExchangeRate();
        let subtotalUsd = 0;
        (this.cart || []).forEach(item => {
            subtotalUsd += item.price_usd * item.qty;
        });
        const subtotalKhr = Math.round(subtotalUsd * exchangeRate);

        const state = this.getDiscountModalState();
        let discountUsd = 0;

        if (!isNaN(state.value) && state.value > 0) {
            if (state.type === 'percent') {
                discountUsd = subtotalUsd * (Math.min(100, Math.max(0, state.value)) / 100);
            } else if (state.type === 'fixed') {
                discountUsd = Math.min(subtotalUsd, Math.max(0, state.value));
            }
        }

        const discountKhr = Math.round(discountUsd * exchangeRate);
        const newTotalUsd = Math.max(0, subtotalUsd - discountUsd);
        const newTotalKhr = Math.round(newTotalUsd * exchangeRate);

        const elSubtotal = document.getElementById('discPreviewSubtotal');
        const elAmount = document.getElementById('discPreviewAmount');
        const elTotalUsd = document.getElementById('discPreviewTotalUsd');
        const elTotalKhr = document.getElementById('discPreviewTotalKhr');

        if (elSubtotal) elSubtotal.textContent = `$${subtotalUsd.toFixed(2)} (${subtotalKhr.toLocaleString()} ៛)`;
        if (elAmount) elAmount.textContent = `-$${discountUsd.toFixed(2)} (-${discountKhr.toLocaleString()} ៛)`;
        if (elTotalUsd) elTotalUsd.textContent = `$${newTotalUsd.toFixed(2)}`;
        if (elTotalKhr) elTotalKhr.textContent = `${newTotalKhr.toLocaleString()} ៛`;
    }

    static applyDiscountFromModal() {
        this.clearDiscountModalAlert();

        let subtotalUsd = 0;
        (this.cart || []).forEach(item => {
            subtotalUsd += item.price_usd * item.qty;
        });

        const state = this.getDiscountModalState();

        if (state.isCustom) {
            if (isNaN(state.value)) {
                this.showDiscountModalAlert(I18nManager.t('errDiscountNegative') || 'Please enter a valid discount value');
                return;
            }
            if (state.value < 0) {
                this.showDiscountModalAlert(I18nManager.t('errDiscountNegative') || 'Discount cannot be negative');
                return;
            }
            if (state.type === 'percent' && state.value > 100) {
                this.showDiscountModalAlert(I18nManager.t('errDiscountPercentMax') || 'Percentage discount cannot exceed 100%');
                return;
            }
            if (state.type === 'fixed' && state.value > subtotalUsd) {
                this.showDiscountModalAlert(I18nManager.t('errDiscountAmountMax') || 'Discount amount cannot exceed subtotal');
                return;
            }

            if (state.value === 0) {
                this.setDiscount('0');
            } else if (state.type === 'percent') {
                this.setDiscount(`${state.value}%`);
            } else {
                this.setDiscount(`$${state.value}`);
            }
        } else {
            this.setDiscount(state.rawString);
        }

        this.closeDiscountModal();
    }

    static getCustomerPoints() {
        const cust = this.currentCustomer;
        if (!cust || !cust.name || cust.name === 'Walk-in Guest') return 0;
        if (cust.loyalty_points !== undefined && cust.loyalty_points !== null) {
            return parseInt(cust.loyalty_points || 0, 10);
        }
        if (cust.customer_id) {
            const allCusts = PosStorage.getCustomers()?.customers || [];
            const found = allCusts.find(c => c.id === cust.customer_id);
            if (found && found.loyalty_points !== undefined) {
                return parseInt(found.loyalty_points || 0, 10);
            }
        }
        return 0;
    }

    static calculateTotals() {
        const exchangeRate = this.getExchangeRate();

        let subtotalUsd = 0;
        this.cart.forEach(item => {
            subtotalUsd += item.price_usd * item.qty;
        });
        subtotalUsd = Math.round(subtotalUsd * 100) / 100;

        let discountUsd = 0;
        if (this.currentDiscount.type === 'percent') {
            discountUsd = subtotalUsd * (this.currentDiscount.value / 100);
        } else if (this.currentDiscount.type === 'fixed') {
            discountUsd = Math.min(subtotalUsd, this.currentDiscount.value);
        }
        discountUsd = Math.round(discountUsd * 100) / 100;

        const billBeforePoints = Math.max(0, Math.round((subtotalUsd - discountUsd) * 100) / 100);

        let pointsDiscountUsd = 0;
        let pointsToRedeem = 0;

        const custPoints = this.getCustomerPoints();
        if (this.pointsApplied && custPoints > 0 && billBeforePoints > 0) {
            const maxPointsForBill = Math.floor(billBeforePoints * 10);
            pointsToRedeem = Math.min(custPoints, maxPointsForBill);
            pointsDiscountUsd = Math.min(billBeforePoints, Math.round((pointsToRedeem / 10) * 100) / 100);
            this.pointsToRedeem = pointsToRedeem;
            this.pointsDiscountUsd = pointsDiscountUsd;
        } else {
            this.pointsToRedeem = 0;
            this.pointsDiscountUsd = 0.00;
        }

        const totalDiscountUsd = Math.round((discountUsd + this.pointsDiscountUsd) * 100) / 100;
        const totalUsd = Math.max(0, Math.round((subtotalUsd - totalDiscountUsd) * 100) / 100);
        const subtotalKhr = Math.round(subtotalUsd * exchangeRate);
        const totalKhr = Math.round(totalUsd * exchangeRate);

        return {
            subtotalUsd,
            subtotalKhr,
            discountUsd,
            pointsDiscountUsd: this.pointsDiscountUsd || 0,
            pointsToRedeem: this.pointsToRedeem || 0,
            totalDiscountUsd,
            totalUsd,
            totalKhr,
            exchangeRate
        };
    }

    static updateCartLoyaltyBox(totals) {
        if (!totals) totals = this.calculateTotals();
        const box = document.getElementById('cartLoyaltyBox');
        const pointsText = document.getElementById('cartLoyaltyPointsText');
        const actionBtn = document.getElementById('btnCartLoyaltyAction');
        const pointsRow = document.getElementById('cartPointsDiscountRow');
        const pointsRowText = document.getElementById('cartPointsDiscountText');
        const pointsRowLabel = document.getElementById('cartPointsDiscountLabel');

        const isKm = (I18nManager.getLang() === 'km');
        const custPoints = this.getCustomerPoints();
        const billBeforePoints = Math.max(0, Math.round((totals.subtotalUsd - totals.discountUsd) * 100) / 100);

        if (custPoints > 0 && (this.cart || []).length > 0) {
            const maxPointsForBill = Math.floor(billBeforePoints * 10);
            const usablePoints = Math.min(custPoints, maxPointsForBill);
            const usableUsd = (usablePoints / 10).toFixed(2);
            const ptsLabel = isKm ? 'ពិន្ទុ' : 'pts';

            if (box) {
                box.style.display = 'flex';
                box.classList.add('is-active');
            }
            if (pointsText) {
                pointsText.textContent = `${usablePoints} ${ptsLabel} = $${usableUsd}`;
            }

            if (this.pointsApplied && totals.pointsDiscountUsd > 0) {
                if (box) box.classList.add('has-applied');
                if (actionBtn) {
                    actionBtn.textContent = isKm ? 'លុបចេញ' : 'Remove';
                    actionBtn.setAttribute('data-action', 'remove');
                    actionBtn.classList.add('is-remove');
                }
                if (pointsRow) {
                    pointsRow.style.display = 'flex';
                    pointsRow.classList.add('is-active');
                }
                if (pointsRowLabel) {
                    pointsRowLabel.textContent = isKm ? 'បញ្ចុះតម្លៃពិន្ទុ' : 'Points discount';
                }
                if (pointsRowText) {
                    pointsRowText.textContent = `-$${totals.pointsDiscountUsd.toFixed(2)}`;
                }
            } else {
                if (box) box.classList.remove('has-applied');
                if (actionBtn) {
                    actionBtn.textContent = isKm ? 'អនុវត្ត' : 'Apply';
                    actionBtn.setAttribute('data-action', 'apply');
                    actionBtn.classList.remove('is-remove');
                }
                if (pointsRow) {
                    pointsRow.style.display = 'none';
                    pointsRow.classList.remove('is-active');
                }
            }
        } else {
            if (box) {
                box.style.display = 'none';
                box.classList.remove('is-active');
                box.classList.remove('has-applied');
            }
            if (pointsRow) {
                pointsRow.style.display = 'none';
                pointsRow.classList.remove('is-active');
            }
            if (actionBtn) {
                actionBtn.textContent = isKm ? 'អនុវត្ត' : 'Apply';
                actionBtn.setAttribute('data-action', 'apply');
                actionBtn.classList.remove('is-remove');
            }
        }
    }

    static toggleCartLoyaltyPoints() {
        const isKm = (I18nManager.getLang() === 'km');
        const actionBtn = document.getElementById('btnCartLoyaltyAction');
        const isRemove = this.pointsApplied || (actionBtn && actionBtn.getAttribute('data-action') === 'remove');

        if (isRemove) {
            this.pointsApplied = false;
            this.pointsToRedeem = 0;
            this.pointsDiscountUsd = 0.00;
            const msg = isKm ? 'បានលុបការបញ្ចុះតម្លៃពិន្ទុ' : 'Points discount removed';
            if (typeof Toast !== 'undefined' && Toast.show) Toast.show(msg, 'info');
            this.renderCart();
            return;
        }

        const custPoints = this.getCustomerPoints();
        if (custPoints <= 0) {
            const msg = isKm ? 'អតិថិជនគ្មានពិន្ទុគ្រប់គ្រាន់ទេ' : 'Customer has no loyalty points';
            if (typeof Toast !== 'undefined' && Toast.show) Toast.show(msg, 'warning');
            return;
        }

        const totals = this.calculateTotals();
        const billBeforePoints = Math.max(0, totals.subtotalUsd - totals.discountUsd);
        if (billBeforePoints <= 0) {
            const msg = isKm ? 'មិនអាចប្រើពិន្ទុលើវិក្កយបត្រ $0 បានទេ' : 'Cannot apply points to a $0 bill';
            if (typeof Toast !== 'undefined' && Toast.show) Toast.show(msg, 'warning');
            return;
        }

        this.pointsApplied = true;
        const msg = isKm
            ? `បានអនុវត្តការបញ្ចុះតម្លៃពិន្ទុ`
            : `Points discount applied`;
        if (typeof Toast !== 'undefined' && Toast.show) Toast.show(msg, 'success');
        this.renderCart();
    }

    static renderCart() {
        const cartList = document.getElementById('cartList');
        const countBadge = document.getElementById('cartCountBadge');
        const checkoutBtn = document.getElementById('btnOpenCheckout');

        if (!cartList) return;

        const totalQty = (this.cart || []).reduce((sum, it) => sum + it.qty, 0);
        if (countBadge) {
            countBadge.textContent = totalQty;
            countBadge.style.display = totalQty > 0 ? 'inline-flex' : 'none';
        }
        const gotCountBadge = document.getElementById('gotposItemCount');
        if (gotCountBadge) gotCountBadge.textContent = totalQty;

        const colHeaders = document.querySelector('.gotpos-cart-col-headers');
        const discBox = document.getElementById('gotposDiscountBox');
        const finSummary = document.querySelector('.gotpos-financial-summary');
        const methodWrap = document.querySelector('.gotpos-select-method-wrap');
        const detailsAcc = document.getElementById('cartServiceDetailsAccordion');
        const cartCol = document.getElementById('posCartColumn');
        const btnCartPillClear = document.getElementById('btnCartPillClear');

        if (!this.cart || this.cart.length === 0) {
            if (colHeaders) colHeaders.style.display = 'none';
            if (discBox) discBox.style.display = 'none';
            if (finSummary) finSummary.style.display = 'none';
            if (methodWrap) methodWrap.style.display = 'none';
            if (detailsAcc) detailsAcc.style.display = 'none';
            if (cartCol) cartCol.classList.add('empty-cart');

            const wfBadge = document.getElementById('cartOrderWorkflowBadge');
            if (wfBadge) wfBadge.style.display = 'none';

            cartList.innerHTML = `
                <div class="gotpos-empty-cart-state" id="emptyOrderMessage">
                    <img src="icons/no-order.svg" alt="Empty Cart" class="gotpos-empty-cart-img">
                </div>
            `;

            if (checkoutBtn) {
                checkoutBtn.disabled = true;
                checkoutBtn.classList.add('is-disabled');
                checkoutBtn.classList.remove('is-active');
            }
            if (btnCartPillClear) btnCartPillClear.disabled = true;
            const btnCartPillDiscount = document.getElementById('btnCartPillDiscount');
            if (btnCartPillDiscount) {
                btnCartPillDiscount.disabled = true;
                btnCartPillDiscount.classList.remove('active');
            }
            const cartDiscountBadge = document.getElementById('cartDiscountBadge');
            if (cartDiscountBadge) cartDiscountBadge.style.display = 'none';
        } else {
            if (colHeaders) colHeaders.style.display = 'flex';
            if (discBox) discBox.style.display = 'none';
            if (finSummary) finSummary.style.display = 'block';
            if (methodWrap) methodWrap.style.display = 'none';
            if (detailsAcc) detailsAcc.style.display = 'none';
            if (cartCol) cartCol.classList.remove('empty-cart');

            // Operational Workflow Badge & Service Crew Visibility (Tasks 2 & 5)
            const wfBadge = document.getElementById('cartOrderWorkflowBadge');
            const hasWash = this.cart.some(it => it.type === 'service' && !this.isMechanicalService(it));
            const hasMechanical = this.cart.some(it => it.type === 'service' && this.isMechanicalService(it));
            const hasProducts = this.cart.some(it => it.type === 'product');

            if (wfBadge) {
                if (hasWash && hasMechanical) {
                    wfBadge.className = 'cart-order-workflow-badge mixed';
                    wfBadge.innerHTML = `<i class="fa-solid fa-shuffle"></i> <span><strong>MIXED SERVICE</strong>: Step 1 (Bay 4 Lift) &rarr; Step 2 (Wash Bays)</span>`;
                    wfBadge.style.display = 'flex';
                } else if (hasWash) {
                    wfBadge.className = 'cart-order-workflow-badge wash';
                    wfBadge.innerHTML = `<i class="fa-solid fa-shower"></i> <span><strong>WASH SERVICE</strong>: Bay 1, 2, or 3</span>`;
                    wfBadge.style.display = 'flex';
                } else if (hasMechanical) {
                    wfBadge.className = 'cart-order-workflow-badge mechanical';
                    wfBadge.innerHTML = `<i class="fa-solid fa-wrench"></i> <span><strong>MECHANICAL SERVICE</strong>: Bay 4 Lift</span>`;
                    wfBadge.style.display = 'flex';
                } else if (hasProducts) {
                    wfBadge.className = 'cart-order-workflow-badge retail';
                    wfBadge.innerHTML = `<i class="fa-solid fa-box"></i> <span><strong>RETAIL PRODUCTS</strong>: Counter pickup</span>`;
                    wfBadge.style.display = 'flex';
                } else {
                    wfBadge.style.display = 'none';
                }
            }

            const washerGroup = document.getElementById('cartWasherGroup');
            const mechGroup = document.getElementById('cartMechanicGroup');
            if (washerGroup) washerGroup.style.display = hasWash ? 'block' : 'none';
            if (mechGroup) mechGroup.style.display = hasMechanical ? 'block' : 'none';

            if (btnCartPillClear) btnCartPillClear.disabled = false;
            const btnCartPillDiscount = document.getElementById('btnCartPillDiscount');
            if (btnCartPillDiscount) {
                btnCartPillDiscount.disabled = false;
            }

            let html = '';
            this.cart.forEach((it, idx) => {
                const lineTotalUsd = it.price_usd * it.qty;
                const isFree = (it.is_member_benefit || it.price_usd === 0);
                const freeBadge = isFree ? `<span class="cart-free-badge">${I18nManager.t('includedNoCharge') || 'FREE'}</span>` : '';
                const upsellBadge = it.is_upsell ? `<span class="badge-accent" style="font-size: 0.65rem; margin-left: 0.35rem; font-weight: 700; background: #ede9fe; color: #7c3aed; padding: 1px 5px; border-radius: 4px;">UPSELL</span>` : '';

                html += `
                    <div class="cart-item-row gotpos-cart-row">
                        <div class="gotpos-col-product">
                            <span class="gotpos-item-title">${this.escapeHtml(it.name_km || it.name_en)} ${freeBadge}${upsellBadge}</span>
                            <span class="gotpos-item-sub">${this.escapeHtml(it.name_en)}${it.note ? " • " + this.escapeHtml(it.note) : ""}</span>
                        </div>
                        <div class="gotpos-col-qty">
                            <div class="qty-control">
                                <button type="button" class="qty-btn" onclick="PosApp.updateCartQty(${idx}, -1)">-</button>
                                <span class="qty-val">${it.qty}</span>
                                <button type="button" class="qty-btn" onclick="PosApp.updateCartQty(${idx}, 1)">+</button>
                            </div>
                        </div>
                        <div class="gotpos-col-subtotal">
                            <span class="gotpos-item-price">${isFree ? "$0.00" : "$" + lineTotalUsd.toFixed(2)}</span>
                            <button type="button" class="gotpos-remove-x" onclick="PosApp.removeCartItem(${idx})" title="Remove"><i class="fa-solid fa-xmark"></i></button>
                        </div>
                    </div>
                `;
            });
            cartList.innerHTML = html;
            if (checkoutBtn) checkoutBtn.disabled = false;
        }

        // Update Totals Summary
        const totals = this.calculateTotals();
        const subtotalEl = document.getElementById('cartSubtotalText');
        if (subtotalEl) {
            subtotalEl.textContent = `$${totals.subtotalUsd.toFixed(2)}`;
        }

        const discRow = document.getElementById('discountSummaryRow');
        const discText = document.getElementById('cartDiscountText');
        const discLabel = document.getElementById('cartDiscountLabel');
        const btnCartPillDiscount = document.getElementById('btnCartPillDiscount');
        const cartDiscountBadge = document.getElementById('cartDiscountBadge');

        // Dynamic GOTPOS Discount Voucher Box
        const gotposDiscBox = document.getElementById('gotposDiscountBox');
        const gotposDiscLabel = document.getElementById('gotposDiscountLabel');
        const gotposBtnApply = document.getElementById('btnGotposApplyDiscount');
        const gotposBtnRemove = document.getElementById('btnGotposRemoveDiscount');

        if (totals.discountUsd > 0) {
            if (discRow) {
                discRow.style.display = 'flex';
                discRow.classList.add('is-active');
            }
            if (discText) discText.textContent = `-$${totals.discountUsd.toFixed(2)}`;
            if (discLabel) {
                let detail = '';
                if (this.currentDiscount.type === 'percent') {
                    detail = ` (${this.currentDiscount.value}%)`;
                } else if (this.currentDiscount.type === 'fixed') {
                    detail = ` ($${this.currentDiscount.value.toFixed(2)})`;
                }
                discLabel.textContent = `${I18nManager.t('discount') || 'Discount'}${detail}`;
            }
            if (btnCartPillDiscount) {
                btnCartPillDiscount.classList.add('active');
            }
            if (cartDiscountBadge) {
                cartDiscountBadge.style.display = 'inline-flex';
                if (this.currentDiscount.type === 'percent') {
                    cartDiscountBadge.textContent = `${this.currentDiscount.value}%`;
                } else {
                    cartDiscountBadge.textContent = `$${this.currentDiscount.value}`;
                }
            }

            // Update Voucher Box State
            let discStr = '';
            if (this.currentDiscount.type === 'percent') {
                discStr = `${this.currentDiscount.value}%`;
            } else if (this.currentDiscount.type === 'fixed') {
                discStr = `$${this.currentDiscount.value.toFixed(2)}`;
            }
            if (gotposDiscLabel) {
                gotposDiscLabel.removeAttribute('data-i18n');
                gotposDiscLabel.textContent = `${I18nManager.t('discount') || 'Discount'}: ${discStr} (-$${totals.discountUsd.toFixed(2)})`;
            }
            if (gotposBtnApply) {
                gotposBtnApply.setAttribute('data-i18n', 'edit');
                gotposBtnApply.textContent = I18nManager.t('edit') || 'Edit';
            }
            if (gotposBtnRemove) {
                gotposBtnRemove.style.display = 'inline-flex';
            }
            if (gotposDiscBox) {
                gotposDiscBox.classList.add('has-discount');
            }

            const btnPastelDisc = document.getElementById('btnPastelDiscount');
            if (btnPastelDisc) {
                btnPastelDisc.classList.add('has-discount');
                const label = btnPastelDisc.querySelector('.pastel-label');
                if (label) {
                    label.removeAttribute('data-i18n');
                    label.textContent = `${I18nManager.t('discount') || 'Discount'} (${discStr})`;
                }
            }
        } else {
            if (discRow) {
                discRow.style.display = 'none';
                discRow.classList.remove('is-active');
            }
            if (btnCartPillDiscount) {
                btnCartPillDiscount.classList.remove('active');
            }
            if (cartDiscountBadge) {
                cartDiscountBadge.style.display = 'none';
            }

            // Reset Voucher Box State
            if (gotposDiscLabel) {
                gotposDiscLabel.setAttribute('data-i18n', 'addDiscount');
                gotposDiscLabel.textContent = I18nManager.t('addDiscount') || 'Add Discount';
            }
            if (gotposBtnApply) {
                gotposBtnApply.setAttribute('data-i18n', 'apply');
                gotposBtnApply.textContent = I18nManager.t('apply') || 'Apply';
            }
            if (gotposBtnRemove) {
                gotposBtnRemove.style.display = 'none';
            }
            if (gotposDiscBox) {
                gotposDiscBox.classList.remove('has-discount');
            }

            const btnPastelDisc = document.getElementById('btnPastelDiscount');
            if (btnPastelDisc) {
                btnPastelDisc.classList.remove('has-discount');
                const label = btnPastelDisc.querySelector('.pastel-label');
                if (label) {
                    label.setAttribute('data-i18n', 'discount');
                    label.textContent = I18nManager.t('discount') || 'Discount';
                }
            }
        }

        // Update Loyalty Points Summary Box & Points Discount Row
        this.updateCartLoyaltyBox(totals);

        const totalUsdEl = document.getElementById('cartTotalUsd');
        if (totalUsdEl) totalUsdEl.textContent = `$${totals.totalUsd.toFixed(2)}`;
        const totalKhrEl = document.getElementById('cartTotalKhr');
        if (totalKhrEl) totalKhrEl.textContent = `${totals.totalKhr.toLocaleString()} ៛`;

        // Update Checkout Button State
        this.updateCheckoutButtonState();

        // Update Catalog Grid Checkmarks
        this.updateCatalogCartBadges();

        // Update Cart Wait Time & Trigger Server Refresh
        this.updateWaitTimesUI();
        this.fetchWaitTimes();

        // Check for upsell offer
        this.checkCartUpsellRules();
    }

    /**
     * Update Collect Payment button based on cart and lock states
     */
    static updateCheckoutButtonState() {
        const payBtn = document.getElementById('btnOpenCheckout');
        const helperText = document.getElementById('checkoutHelperText');
        if (!payBtn) return;

        if (this.isDayLocked || this.isDayClosed) {
            payBtn.disabled = true;
            payBtn.classList.remove('is-active');
            payBtn.classList.add('is-disabled');
            payBtn.style.opacity = '0.5';
            payBtn.style.pointerEvents = 'none';
            payBtn.innerHTML = `
                <span class="btn-checkout-content">
                    <i class="fa-solid fa-lock checkout-btn-icon"></i>
                    <span class="checkout-btn-text">Sales Locked</span>
                </span>
            `;
            if (helperText) helperText.style.display = 'none';
            return;
        }

        if (!this.activeShift && this.currentUser?.role === 'cashier') {
            payBtn.disabled = true;
            payBtn.classList.remove('is-active');
            payBtn.classList.add('is-disabled');
            payBtn.style.opacity = '0.5';
            payBtn.style.pointerEvents = 'none';
            payBtn.innerHTML = `
                <span class="btn-checkout-content">
                    <i class="fa-solid fa-door-closed checkout-btn-icon"></i>
                    <span class="checkout-btn-text">Start Shift First</span>
                </span>
            `;
            if (helperText) helperText.style.display = 'none';
            return;
        }

        payBtn.style.opacity = '1';
        payBtn.style.pointerEvents = '';
        const processText = I18nManager.t('processToPayment') || 'Process to Payment';

        if (!this.cart || this.cart.length === 0) {
            payBtn.disabled = true;
            payBtn.classList.remove('is-active');
            payBtn.classList.add('is-disabled');
            payBtn.innerHTML = `
                <span class="btn-checkout-content">
                    <span class="checkout-btn-text" data-i18n="processToPayment">${processText}</span>
                </span>
            `;
            if (helperText) helperText.style.display = 'none';
        } else {
            payBtn.disabled = false;
            payBtn.classList.add('is-active');
            payBtn.classList.remove('is-disabled');
            payBtn.innerHTML = `
                <span class="btn-checkout-content">
                    <span class="checkout-btn-text" data-i18n="processToPayment">${processText}</span>
                </span>
            `;
            if (helperText) helperText.style.display = 'none';
        }
    }

    // ========================================================
    // CUSTOMER & VEHICLE LOOKUP
    // ========================================================
    static handleCustomerSearch(query) {
        const q = (query || '').trim().toLowerCase();
        const dropdown = document.getElementById('custDropdown');
        if (!dropdown) return;

        const panel = document.getElementById('panelSavedCustomers');
        if (panel && panel.style.display !== 'none') {
            dropdown.classList.remove('open');
            this.custSearchHighlightedIndex = -1;
            return;
        }

        if (q.length < 1) {
            dropdown.classList.remove('open');
            this.custSearchHighlightedIndex = -1;
            return;
        }

        const data = PosStorage.getCustomers();
        const vehicles = Array.isArray(data.vehicles) ? data.vehicles : [];
        const customers = Array.isArray(data.customers) ? data.customers : [];
        const isKm = (I18nManager.getLang() === 'km');

        // Requirement 4: Group multi-vehicle customers into one row per customer with +N badge
        const matches = [];
        const seenCustIds = new Set();

        // 1. Search customers and their vehicles
        customers.forEach(cust => {
            const custVehicles = vehicles.filter(v => v.customer_id == cust.id);
            const matchName = (cust.name || '').toLowerCase().includes(q);
            const matchPhone = (cust.phone || '').toLowerCase().includes(q);
            const matchedVeh = custVehicles.filter(v => (v.plate_number || '').toLowerCase().includes(q));

            if (matchName || matchPhone || matchedVeh.length > 0) {
                seenCustIds.add(cust.id);
                let sortedVehicles = [...custVehicles];
                if (matchedVeh.length > 0) {
                    sortedVehicles.sort((a, b) => {
                        const aMatch = (a.plate_number || '').toLowerCase().includes(q);
                        const bMatch = (b.plate_number || '').toLowerCase().includes(q);
                        return (bMatch ? 1 : 0) - (aMatch ? 1 : 0);
                    });
                }
                matches.push({
                    customer_id: cust.id,
                    name: cust.name || 'Customer',
                    phone: cust.phone || '',
                    membership_level: cust.membership_level || 'standard',
                    loyalty_points: parseInt(cust.loyalty_points || 0),
                    total_visits: parseInt(cust.total_visits || 0),
                    vehicles: sortedVehicles
                });
            }
        });

        // 2. Also check for vehicles whose customer wasn't matched or is orphaned
        vehicles.forEach(v => {
            if (v.customer_id && seenCustIds.has(v.customer_id)) return;
            const matchPlate = (v.plate_number || '').toLowerCase().includes(q);
            if (matchPlate) {
                const cust = customers.find(c => c.id == v.customer_id) || {};
                matches.push({
                    customer_id: cust.id || null,
                    name: cust.name || 'Customer',
                    phone: cust.phone || '',
                    membership_level: cust.membership_level || 'standard',
                    loyalty_points: parseInt(cust.loyalty_points || 0),
                    total_visits: parseInt(cust.total_visits || 0),
                    vehicles: [v]
                });
            }
        });

        if (matches.length === 0) {
            const noCustText = I18nManager.t('noCustomerFound') || 'No customer found';
            const newCustBtnText = I18nManager.t('newCustomerBtn') || '+ New Customer';
            dropdown.innerHTML = `
                <div class="cust-dropdown-empty">
                    <span class="cust-empty-msg">${this.escapeHtml(noCustText)}</span>
                    <button type="button" class="btn btn-sm btn-outline btn-dropdown-new-cust" id="btnDropdownNewCust">
                        <i class="fa-solid fa-plus"></i> <span>${this.escapeHtml(newCustBtnText)}</span>
                    </button>
                </div>
            `;
            const btnNew = dropdown.querySelector('#btnDropdownNewCust');
            if (btnNew) {
                btnNew.addEventListener('click', (e) => {
                    e.stopPropagation();
                    dropdown.classList.remove('open');
                    this.custSearchHighlightedIndex = -1;
                    document.getElementById('formAddCustomer')?.reset();
                    const vtypeEl = document.getElementById('newCustVehicleType');
                    if (vtypeEl) {
                        vtypeEl.value = this.selectedVehicleType;
                        vtypeEl.dispatchEvent(new Event('change'));
                    }
                    const curQuery = (document.getElementById('custSearchInput')?.value || '').trim();
                    if (/^\d+$/.test(curQuery)) {
                        const phoneEl = document.getElementById('newCustPhone');
                        if (phoneEl) phoneEl.value = curQuery;
                    } else if (curQuery) {
                        const plateEl = document.getElementById('newCustPlate');
                        if (plateEl) plateEl.value = curQuery.toUpperCase();
                    }
                    document.getElementById('modalCustomer')?.classList.add('open');
                });
            }
            dropdown.classList.add('open');
            this.custSearchHighlightedIndex = -1;
            return;
        }

        this.currentCustomerSearchResults = matches;
        let html = '';
        this.currentCustomerSearchResults.forEach((m, idx) => {
            const plainName = this.stripHtml(m.name || 'Customer') || 'Customer';
            const highlightedName = this.highlightMatch(plainName, q);
            const initials = this.getCustomerInitials(plainName);
            const highlightedPhone = this.highlightMatch(m.phone || '', q);
            const points = parseInt(m.loyalty_points || 0);
            const level = (m.membership_level || 'standard').toLowerCase();
            const visits = parseInt(m.total_visits || 0);

            const isVip = (level === 'gold' || level === 'vip' || plainName.toLowerCase().includes('vip'));
            const isPlatinum = (level === 'platinum');
            let avatarClass = '';
            if (isPlatinum) avatarClass = 'avatar-platinum';
            else if (isVip) avatarClass = 'avatar-vip';

            let tierClass = 'tier-standard';
            let tierIcon = 'fa-shield-halved';
            let tierLabel = m.membership_level || 'Standard';
            if (level === 'platinum') {
                tierClass = 'tier-platinum';
                tierIcon = 'fa-gem';
                tierLabel = 'Platinum';
            } else if (isVip) {
                tierClass = 'tier-gold';
                tierIcon = 'fa-crown';
                tierLabel = 'VIP';
            } else {
                tierClass = 'tier-standard';
                tierIcon = 'fa-shield-halved';
                tierLabel = 'Standard';
            }

            const tierHtml = `<span class="tier-pill ${tierClass}"><i class="fa-solid ${tierIcon}"></i> ${this.escapeHtml(tierLabel)}</span>`;
            const pointsHtml = (points > 0)
                ? `<span class="points-pill"><i class="fa-solid fa-star"></i> ${points} pts</span>`
                : '';
            const visitsHtml = (visits > 0)
                ? `<span class="visit-badge"><i class="fa-solid fa-car"></i> ${visits} ${isKm ? 'លើក' : 'visits'}</span>`
                : '';

            const vehCount = (m.vehicles || []).length;
            let chipsHtml = '';
            let detailHtml = '';

            if (vehCount > 0) {
                const firstVeh = m.vehicles[0];
                const firstPlate = this.escapeHtml(firstVeh.plate_number || '');
                const firstVtype = firstVeh.vehicle_type || 'small_car';
                let firstIcon = 'fa-car';
                if (firstVtype === 'motorbike') firstIcon = 'fa-motorcycle';
                else if (firstVtype === 'van_truck') firstIcon = 'fa-truck';
                else if (firstVtype === 'suv_pickup') firstIcon = 'fa-truck-pickup';

                const highlightedFirstPlate = this.highlightMatch(firstPlate, q);

                chipsHtml = `
                    <button type="button" class="cust-vehicle-chip btn-search-chip"
                        data-plate="${firstPlate}"
                        data-vtype="${firstVtype}"
                        data-name="${this.escapeHtml(plainName)}"
                        data-phone="${this.escapeHtml(m.phone || '')}"
                        data-cid="${m.customer_id || ''}"
                        data-vid="${firstVeh.id || ''}"
                        title="${firstPlate}">
                        <i class="fa-solid ${firstIcon}"></i>
                        <span>${highlightedFirstPlate}</span>
                    </button>
                `;

                if (vehCount > 1) {
                    chipsHtml += `
                        <button type="button" class="btn-toggle-vehicles btn-search-toggle-veh" data-idx="${idx}" title="View all ${vehCount} vehicles">
                            <i class="fa-solid fa-chevron-down"></i>
                            <span>+${vehCount - 1}</span>
                        </button>
                    `;

                    m.vehicles.forEach(v => {
                        const vPlate = this.escapeHtml(v.plate_number || '');
                        const vtype = this.escapeHtml(v.vehicle_type || 'small_car');
                        const model = this.escapeHtml(v.make_model || '');
                        const color = this.escapeHtml(v.color || '');

                        let vtypeLabel = vtype;
                        if (vtype === 'small_car') vtypeLabel = isKm ? 'ឡានតូច' : 'Small Car';
                        else if (vtype === 'suv_pickup') vtypeLabel = isKm ? 'ឡានធំ/SUV' : 'SUV/Pickup';
                        else if (vtype === 'motorbike') vtypeLabel = isKm ? 'ម៉ូតូ' : 'Motorbike';
                        else if (vtype === 'van_truck') vtypeLabel = isKm ? 'ឡានដឹក' : 'Van/Truck';

                        const highlightedVPlate = this.highlightMatch(vPlate, q);

                        detailHtml += `
                            <div class="vehicle-detail-row">
                                <div class="vehicle-detail-info">
                                    <span class="vehicle-detail-plate">${highlightedVPlate}</span>
                                    <span class="vehicle-detail-vtype">${this.escapeHtml(vtypeLabel)}</span>
                                    ${model || color ? `<span class="vehicle-detail-extra">${model}${color ? ` (${color})` : ''}</span>` : ''}
                                </div>
                                <button type="button" class="btn btn-sm btn-outline btn-select-vehicle-sub btn-search-select-sub"
                                    data-plate="${vPlate}"
                                    data-vtype="${vtype}"
                                    data-name="${this.escapeHtml(plainName)}"
                                    data-phone="${this.escapeHtml(m.phone || '')}"
                                    data-cid="${m.customer_id || ''}"
                                    data-vid="${v.id || ''}">
                                    ${I18nManager.t('selectVehicleBtn') || 'Select'}
                                </button>
                            </div>
                        `;
                    });
                }
            }

            html += `
                <div class="saved-cust-card cust-search-row" data-cust-idx="${idx}">
                    <div class="saved-cust-row-main">
                        <div class="saved-cust-avatar ${avatarClass}">${initials}</div>
                        <div class="saved-cust-info">
                            <div class="saved-cust-name-row">
                                <span class="saved-cust-name" title="${this.escapeHtml(plainName)}">${highlightedName}</span>
                                ${tierHtml}
                                ${pointsHtml}
                            </div>
                            <div class="saved-cust-meta-row">
                                ${m.phone ? `<span class="saved-cust-phone"><i class="fa-solid fa-phone"></i> ${highlightedPhone}</span>` : ''}
                                ${visitsHtml}
                            </div>
                        </div>
                        <div class="saved-cust-vehicles">
                            ${chipsHtml}
                        </div>
                    </div>
                    ${detailHtml ? `
                        <div class="cust-vehicles-detail" style="display: none;">
                            ${detailHtml}
                        </div>
                    ` : ''}
                </div>
            `;
        });

        dropdown.innerHTML = html;
        this.custSearchHighlightedIndex = -1;

        const rows = dropdown.querySelectorAll('.cust-search-row');
        rows.forEach((row, idx) => {
            row.addEventListener('mouseenter', () => {
                this.custSearchHighlightedIndex = idx;
                this.updateCustSearchHighlight(rows);
            });

            // Toggle sub-vehicles
            const btnToggle = row.querySelector('.btn-search-toggle-veh');
            const detailBox = row.querySelector('.cust-vehicles-detail');
            if (btnToggle && detailBox) {
                btnToggle.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const isClosed = (detailBox.style.display === 'none' || !detailBox.style.display);
                    detailBox.style.display = isClosed ? 'flex' : 'none';
                    row.classList.toggle('expanded', isClosed);
                    const icon = btnToggle.querySelector('i');
                    if (icon) {
                        icon.className = isClosed ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down';
                    }
                });
            }

            // Sub-vehicle select button click
            row.querySelectorAll('.btn-search-select-sub').forEach(subBtn => {
                subBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const plate = subBtn.getAttribute('data-plate');
                    const name = subBtn.getAttribute('data-name');
                    const phone = subBtn.getAttribute('data-phone');
                    const vtype = subBtn.getAttribute('data-vtype');
                    const cid = subBtn.getAttribute('data-cid') ? parseInt(subBtn.getAttribute('data-cid')) : null;
                    const vid = subBtn.getAttribute('data-vid') ? parseInt(subBtn.getAttribute('data-vid')) : null;
                    this.selectCustomer(plate, name, phone, vtype, cid, vid);
                    dropdown.classList.remove('open');
                    this.custSearchHighlightedIndex = -1;
                });
            });

            // Chip button click
            const chipBtn = row.querySelector('.btn-search-chip');
            if (chipBtn) {
                chipBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const plate = chipBtn.getAttribute('data-plate');
                    const name = chipBtn.getAttribute('data-name');
                    const phone = chipBtn.getAttribute('data-phone');
                    const vtype = chipBtn.getAttribute('data-vtype');
                    const cid = chipBtn.getAttribute('data-cid') ? parseInt(chipBtn.getAttribute('data-cid')) : null;
                    const vid = chipBtn.getAttribute('data-vid') ? parseInt(chipBtn.getAttribute('data-vid')) : null;
                    this.selectCustomer(plate, name, phone, vtype, cid, vid);
                    dropdown.classList.remove('open');
                    this.custSearchHighlightedIndex = -1;
                });
            }

            // Whole row click
            row.addEventListener('click', (e) => {
                if (e.target.closest('.btn-search-select-sub') || e.target.closest('.btn-search-toggle-veh') || e.target.closest('.btn-search-chip')) {
                    return;
                }
                const m = this.currentCustomerSearchResults[idx];
                if (!m) return;

                const vehCount = (m.vehicles || []).length;
                if (vehCount > 1 && detailBox) {
                    // Expand vehicle list so user can pick vehicle
                    const isClosed = (detailBox.style.display === 'none' || !detailBox.style.display);
                    detailBox.style.display = isClosed ? 'flex' : 'none';
                    row.classList.toggle('expanded', isClosed);
                    if (btnToggle) {
                        const icon = btnToggle.querySelector('i');
                        if (icon) icon.className = isClosed ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down';
                    }
                } else {
                    const firstVeh = (m.vehicles && m.vehicles[0]) || {};
                    this.selectCustomer(firstVeh.plate_number || '', m.name, m.phone, firstVeh.vehicle_type || 'small_car', m.customer_id, firstVeh.id || null);
                    dropdown.classList.remove('open');
                    this.custSearchHighlightedIndex = -1;
                }
            });
        });

        dropdown.classList.add('open');
    }

    static selectCustomer(plate, name, phone, vehicleType, customerId = null, vehicleId = null, loyaltyPoints = null, isWalkInGuest = false) {
        const isRegisteredCustomer = Number.isInteger(Number(customerId)) && Number(customerId) > 0;
        if (this.cartContainsServices() && !isRegisteredCustomer) {
            this.showToastNotice(
                'Remove services from the cart before switching to Walk-in Guest.',
                'warning'
            );
            return false;
        }

        const prevCid = this.currentCustomer?.customer_id;
        if (prevCid !== customerId || !customerId) {
            this.pointsApplied = false;
            this.pointsToRedeem = 0;
            this.pointsDiscountUsd = 0;
            this.isLongWaitBannerDismissed = false;
        }
        const cleanName = this.stripHtml(name) || 'Customer';
        const cleanPlate = this.stripHtml(plate);
        if (this.visitAddContext && this.visitAddContext.plate !== this.normalizePlateForVisit(cleanPlate)) {
            this.visitAddContext = null;
        }

        let pts = (loyaltyPoints !== null && loyaltyPoints !== undefined) ? parseInt(loyaltyPoints, 10) : undefined;
        if (pts === undefined && customerId) {
            const allCusts = PosStorage.getCustomers()?.customers || [];
            const found = allCusts.find(c => c.id === customerId);
            if (found && found.loyalty_points !== undefined) {
                pts = parseInt(found.loyalty_points, 10);
            }
        }

        this.currentCustomer = {
            plate: cleanPlate,
            name: cleanName,
            phone: phone || '',
            vehicle_type: vehicleType || this.selectedVehicleType,
            customer_id: customerId,
            vehicle_id: vehicleId,
            is_walk_in_guest: isWalkInGuest === true,
            loyalty_points: (pts !== undefined ? pts : 0)
        };

        // Update UI & Intake Inputs (Task 1)
        document.getElementById('custDropdown')?.classList.remove('open');
        document.getElementById('modalSelectCustomer')?.classList.remove('open');
        this.closeSavedCustomersPanel();
        const plateInp = document.getElementById('custPlateInput');
        if (plateInp) {
            plateInp.value = cleanPlate;
            plateInp.classList.remove('has-error');
        }
        const nameInp = document.getElementById('custNameInput');
        if (nameInp) nameInp.value = cleanName;
        const phoneInp = document.getElementById('custPhoneInput');
        if (phoneInp) phoneInp.value = phone || '';
        const intakeVal = document.getElementById('intakeValidationMsg');
        if (intakeVal) intakeVal.style.display = 'none';

        document.getElementById('custSearchInput').value = cleanPlate;
        document.getElementById('selectedCustBadgeWrap').style.display = 'block';
        document.getElementById('badgePlate').textContent = cleanPlate;
        document.getElementById('badgeName').textContent = cleanName;
        document.getElementById('badgePhone').textContent = phone || '-';

        // Update topbar customer dropdown display
        const topCustName = document.getElementById('topbarCustomerName');
        if (topCustName) {
            topCustName.textContent = cleanPlate ? `${cleanName} (${cleanPlate})` : cleanName;
        }
        const popover = document.getElementById('topbarCustomerPopover');
        if (popover) {
            popover.style.display = 'none';
        }
        document.getElementById('btnCustomerDropdown')?.classList.remove('active');

        // Auto-switch vehicle type if known
        if (vehicleType) {
            this.selectedVehicleType = vehicleType;
            document.querySelectorAll('.vehicle-btn').forEach(btn => {
                btn.classList.toggle('active', btn.getAttribute('data-vtype') === vehicleType);
            });
            this.updateVehiclePricesInCart();
        }

        this.renderCatalog();

        // Vehicle Recognition - Load Customer & Vehicle Profile (Requirement 4)
        this.loadVehicleProfile(cleanPlate);

        // Update GOTPOS Customer Card Header & Refresh Cart
        this.updateGotposCustomerCard();
        this.renderCart();
        return true;
    }

    static setCustomerToWalkIn() {
        const plateInp = document.getElementById('custPlateInput') || document.getElementById('custSearchInput');
        const typedPlate = (plateInp?.value || '').trim();
        const plate = typedPlate ? typedPlate.toUpperCase() : ('W-' + Math.floor(1000 + Math.random() * 9000));
        this.selectCustomer(plate, 'Walk-in Guest', '', this.selectedVehicleType, null, null, null, true);
    }

    static resetCustomer() {
        if (this.cartContainsServices()) {
            this.showToastNotice(
                'Remove services from the cart before switching to Walk-in Guest.',
                'warning'
            );
            return false;
        }

        this.currentCustomer = null;
        this.isLongWaitBannerDismissed = false;
        const longWaitBanner = document.getElementById('cartLongWaitBanner');
        if (longWaitBanner) longWaitBanner.style.display = 'none';
        this.pointsApplied = false;
        this.pointsToRedeem = 0;
        this.pointsDiscountUsd = 0;
        this.currentCustomerBenefits = [];
        this.activeLoyaltyReward = null;
        this.loyaltyRewardGiven = null;
        this.loyaltyRewardActionChosen = false;
        this.activeUpsellOffer = null;
        this._currentUpsellModalOpen = false;
        if (this._dismissedUpsellIds) this._dismissedUpsellIds.clear();
        document.getElementById('modalUpsellPrompt')?.classList.remove('open');
        document.getElementById('selectedCustBadgeWrap').style.display = 'none';

        const plateInp = document.getElementById('custPlateInput');
        if (plateInp) {
            plateInp.value = '';
            plateInp.classList.remove('has-error');
        }
        const nameInp = document.getElementById('custNameInput');
        if (nameInp) nameInp.value = '';
        const phoneInp = document.getElementById('custPhoneInput');
        if (phoneInp) phoneInp.value = '';
        const intakeVal = document.getElementById('intakeValidationMsg');
        if (intakeVal) intakeVal.style.display = 'none';

        document.getElementById('custSearchInput').value = '';
        const topCustName = document.getElementById('topbarCustomerName');
        if (topCustName) {
            topCustName.textContent = I18nManager.t('generalCustomer');
        }
        const profWrap = document.getElementById('cartVehicleProfile');
        if (profWrap) profWrap.style.display = 'none';
        document.getElementById('profMemberPanel')?.setAttribute('style', 'display: none;');
        document.getElementById('cartLoyaltyRewardBanner')?.setAttribute('style', 'display: none;');
        document.getElementById('cartLoyaltyRewardStatusBadge')?.setAttribute('style', 'display: none;');
        if (plateInp) plateInp.focus();
        else document.getElementById('custSearchInput')?.focus();

        // Reset GOTPOS Customer Card Header & Refresh Cart
        this.updateGotposCustomerCard();
        this.renderCatalog();
        this.renderCart();
    }

    // ========================================================
    // SAVED CUSTOMERS DIRECTORY PANEL
    // ========================================================
    static savedCustActiveTab = 'all';
    static savedCustQuery = '';
    static savedCustDebounceTimer = null;
    static savedCustFilteredList = [];
    static savedCustRenderedCount = 0;
    static savedCustBatchSize = 30;
    static savedCustExpandedVehicles = new Set();

    static canAccessCustomerList() {
        const role = (this.currentUser?.role || '').toLowerCase();
        return (role !== 'washer' && role !== 'mechanic');
    }

    static initSavedCustomersPanel() {
        // Search Input in Customer Select Modal
        const searchInp = document.getElementById('selectCustSearchInput');
        const btnClear = document.getElementById('btnClearCustSearch');
        if (searchInp) {
            searchInp.addEventListener('input', (e) => {
                const val = e.target.value || '';
                if (btnClear) btnClear.style.display = val.length > 0 ? 'inline-flex' : 'none';
                this.handleSavedCustomersSearch(val);
            });
        }
        if (btnClear) {
            btnClear.addEventListener('click', () => {
                if (searchInp) {
                    searchInp.value = '';
                    searchInp.focus();
                }
                btnClear.style.display = 'none';
                this.handleSavedCustomersSearch('');
            });
        }

        // Close Button in Customer Select Modal
        const btnCloseModal = document.getElementById('btnCloseSelectCustModal');
        if (btnCloseModal) {
            btnCloseModal.addEventListener('click', () => this.closeCustomerSelectModal());
        }

        // Backdrop Click
        const modalSelect = document.getElementById('modalSelectCustomer');
        if (modalSelect) {
            modalSelect.addEventListener('click', (e) => {
                if (e.target === modalSelect) this.closeCustomerSelectModal();
            });
        }

        // Quick Walk-In Button
        const btnQuickWalkIn = document.getElementById('btnQuickWalkIn');
        if (btnQuickWalkIn) {
            btnQuickWalkIn.addEventListener('click', () => {
                this.setCustomerToWalkIn();
                this.closeCustomerSelectModal();
            });
        }

        // Quick Add Customer Button
        const btnQuickAdd = document.getElementById('btnQuickAddCustomer');
        if (btnQuickAdd) {
            btnQuickAdd.addEventListener('click', () => {
                this.closeCustomerSelectModal();
                document.getElementById('btnOpenNewCustomerModal')?.click();
            });
        }

        // Tab Filter Buttons
        const tabBtns = document.querySelectorAll('.cust-tab-btn');
        tabBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                tabBtns.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                const tab = btn.getAttribute('data-cust-tab');
                this.setSavedCustomersTab(tab);
            });
        });

        // No Match Quick Actions
        const btnUseSearchPlate = document.getElementById('btnUseSearchAsPlate');
        if (btnUseSearchPlate) {
            btnUseSearchPlate.addEventListener('click', () => {
                const q = (this.savedCustQuery || '').trim().toUpperCase();
                if (q) {
                    this.selectCustomer(q, 'Walk-in Guest', '', this.selectedVehicleType, null, null, null, true);
                    this.closeCustomerSelectModal();
                }
            });
        }

        const btnRegisterFromNoMatch = document.getElementById('btnRegisterFromNoMatch');
        if (btnRegisterFromNoMatch) {
            btnRegisterFromNoMatch.addEventListener('click', () => {
                const q = (this.savedCustQuery || '').trim();
                this.closeCustomerSelectModal();
                document.getElementById('btnOpenNewCustomerModal')?.click();
                if (/^\d+$/.test(q)) {
                    const phoneEl = document.getElementById('newCustPhone');
                    if (phoneEl) phoneEl.value = q;
                } else if (q) {
                    const plateEl = document.getElementById('newCustPlate');
                    if (plateEl) plateEl.value = q.toUpperCase();
                }
            });
        }

        const btnOpen = document.getElementById('btnOpenSavedCustomers');
        if (btnOpen) {
            btnOpen.addEventListener('click', (e) => {
                e.stopPropagation();
                this.openCustomerSelectModal();
            });
        }

        const listWrap = document.getElementById('savedCustListWrap');
        if (listWrap) {
            listWrap.addEventListener('scroll', () => {
                if (listWrap.scrollTop + listWrap.clientHeight >= listWrap.scrollHeight - 60) {
                    this.renderSavedCustomersBatch();
                }
            });
        }

        const itemsContainer = document.getElementById('savedCustItems');
        if (itemsContainer) {
            itemsContainer.addEventListener('click', (e) => {
                const btnToggle = e.target.closest('.btn-toggle-vehicles');
                if (btnToggle) {
                    e.stopPropagation();
                    const custId = parseInt(btnToggle.getAttribute('data-cust-id'));
                    if (this.savedCustExpandedVehicles.has(custId)) {
                        this.savedCustExpandedVehicles.delete(custId);
                    } else {
                        this.savedCustExpandedVehicles.add(custId);
                    }
                    this.renderSavedCustomersList(false);
                    return;
                }

                const vehicleChip = e.target.closest('.cust-vehicle-chip') || e.target.closest('.btn-select-vehicle-sub');
                if (vehicleChip) {
                    e.stopPropagation();
                    const plate = vehicleChip.getAttribute('data-plate');
                    const vtype = vehicleChip.getAttribute('data-vtype');
                    const name = vehicleChip.getAttribute('data-name');
                    const phone = vehicleChip.getAttribute('data-phone');
                    const cid = vehicleChip.getAttribute('data-cid') ? parseInt(vehicleChip.getAttribute('data-cid')) : null;
                    const vid = vehicleChip.getAttribute('data-vid') ? parseInt(vehicleChip.getAttribute('data-vid')) : null;
                    this.selectCustomer(plate, name, phone, vtype, cid, vid);
                    this.closeSavedCustomersPanel();
                    return;
                }

                const card = e.target.closest('.saved-cust-card');
                if (card) {
                    const custId = parseInt(card.getAttribute('data-cust-id'));
                    const cust = (this.savedCustFilteredList || []).find(c => c.id === custId);
                    if (cust && cust.vehicles && cust.vehicles.length === 1) {
                        const firstVeh = cust.vehicles[0];
                        const cleanCustName = this.stripHtml(cust.name || 'Customer');
                        this.selectCustomer(firstVeh.plate_number, cleanCustName, cust.phone, firstVeh.vehicle_type, cust.id, firstVeh.id);
                        this.closeSavedCustomersPanel();
                    } else if (cust && cust.vehicles && cust.vehicles.length > 1) {
                        if (this.savedCustExpandedVehicles.has(custId)) {
                            this.savedCustExpandedVehicles.delete(custId);
                        } else {
                            this.savedCustExpandedVehicles.add(custId);
                        }
                        this.renderSavedCustomersList(false);
                    } else if (cust) {
                        const cleanCustName = this.stripHtml(cust.name || 'Customer');
                        const randomPlate = 'W-' + Math.floor(1000 + Math.random() * 9000);
                        this.selectCustomer(randomPlate, cleanCustName, cust.phone, this.selectedVehicleType, cust.id, null);
                        this.closeSavedCustomersPanel();
                    }
                }
            });
        }
    }

    static openCustomerSelectModal() {
        if (!this.canAccessCustomerList()) {
            this.showToast('warning', I18nManager.t('accessRestricted') || 'Access restricted');
            return;
        }

        const modal = document.getElementById('modalSelectCustomer');
        if (!modal) return;

        // Hide autocomplete dropdown so they do not collide
        document.getElementById('custDropdown')?.classList.remove('open');

        modal.classList.add('open');

        const searchInp = document.getElementById('selectCustSearchInput');
        if (searchInp) {
            searchInp.value = '';
            setTimeout(() => searchInp.focus(), 80);
        }
        const btnClear = document.getElementById('btnClearCustSearch');
        if (btnClear) btnClear.style.display = 'none';

        this.savedCustQuery = '';
        this.renderSavedCustomersList(true);

        const data = PosStorage.getCustomers();
        const isOffline = !navigator.onLine || (typeof this.isOnline !== 'undefined' && !this.isOnline);
        if ((!data.customers || data.customers.length === 0) && !isOffline) {
            this.refreshSavedCustomersList(false);
        }
    }

    static closeCustomerSelectModal() {
        const modal = document.getElementById('modalSelectCustomer');
        if (modal) modal.classList.remove('open');
        this.closeSavedCustomersPanel();
    }

    static openSavedCustomersPanel() {
        this.openCustomerSelectModal();
    }

    static closeSavedCustomersPanel() {
        const modal = document.getElementById('modalSelectCustomer');
        if (modal) modal.classList.remove('open');
        const panel = document.getElementById('panelSavedCustomers');
        if (panel) panel.style.display = 'none';
        const iconBtn = document.getElementById('btnOpenSavedCustomers');
        if (iconBtn) {
            iconBtn.classList.remove('active');
            if (iconBtn.dataset.origTitle) {
                iconBtn.setAttribute('title', iconBtn.dataset.origTitle);
            }
        }
    }

    static updateGotposCustomerCard() {
        const nameDisplay = document.getElementById('gotposCustNameDisplay');
        const tierDisplay = document.getElementById('gotposCustTierDisplay');
        const loyaltyRow = document.getElementById('gotposCustLoyaltyRow');
        const loyaltyVal = document.getElementById('gotposCustLoyaltyVal');
        const avatarEl = document.getElementById('gotposCustAvatar');
        const btnReset = document.getElementById('btnGotposResetCustomer');
        const isKm = (I18nManager.getLang() === 'km');
        const showServices = !this.isWalkInGuestSelected();
        const quickServiceButton = document.getElementById('btnQuickService');
        const dockHint = document.querySelector('#posBottomDock .dock-hint-badge span');
        if (quickServiceButton) quickServiceButton.style.display = showServices ? '' : 'none';
        if (dockHint) {
            dockHint.textContent = showServices
                ? 'Select a service or product and add it to the cart.'
                : 'Select a product and add it to the cart.';
        }

        if (!this.currentCustomer || !this.currentCustomer.name || this.currentCustomer.name === 'Walk-in Guest') {
            if (nameDisplay) nameDisplay.textContent = isKm ? 'ភ្ញៀវទូទៅ' : 'Walk-in Guest';
            if (tierDisplay) {
                const plateStr = this.currentCustomer?.plate ? ` • ${this.currentCustomer.plate}` : '';
                tierDisplay.textContent = (isKm ? 'អតិថិជនធម្មតា' : 'Standard Guest') + plateStr;
            }
            if (loyaltyRow) loyaltyRow.style.display = 'none';
            if (avatarEl) {
                avatarEl.innerHTML = '<i class="fa-solid fa-user"></i>';
                avatarEl.style.backgroundColor = '';
                avatarEl.style.color = '';
            }
            if (btnReset) btnReset.style.display = 'inline-flex';
            return;
        }

        const cust = this.currentCustomer;
        if (nameDisplay) nameDisplay.textContent = cust.name;

        let tier = 'Standard';
        let points = 0;
        if (cust.customer_id) {
            const allCusts = PosStorage.getCustomers()?.customers || [];
            const found = allCusts.find(c => c.id === cust.customer_id);
            if (found) {
                tier = found.membership_level || 'Standard';
                points = parseInt(found.loyalty_points || 0);
            } else if (cust.loyalty_points !== undefined) {
                points = parseInt(cust.loyalty_points || 0);
            }
        } else if (cust.loyalty_points !== undefined) {
            points = parseInt(cust.loyalty_points || 0);
        }

        const tierUpper = tier.charAt(0).toUpperCase() + tier.slice(1).toLowerCase();
        const plateStr = cust.plate ? ` • ${cust.plate}` : '';

        if (tierDisplay) {
            tierDisplay.textContent = `${tierUpper} Member${plateStr}`;
        }

        if (loyaltyRow) {
            loyaltyRow.style.display = 'none';
        }

        if (avatarEl) {
            const initials = this.getCustomerInitials(cust.name);
            avatarEl.textContent = initials;
            const lvl = tier.toLowerCase();
            if (lvl === 'vip' || lvl === 'gold') {
                avatarEl.style.backgroundColor = '#fef3c7';
                avatarEl.style.color = '#d97706';
            } else if (lvl === 'platinum') {
                avatarEl.style.backgroundColor = '#ede9fe';
                avatarEl.style.color = '#7c3aed';
            } else if (lvl === 'silver') {
                avatarEl.style.backgroundColor = '#f1f5f9';
                avatarEl.style.color = '#475569';
            } else {
                avatarEl.style.backgroundColor = '#e0f2fe';
                avatarEl.style.color = '#0284c7';
            }
        }

        if (btnReset) btnReset.style.display = 'inline-flex';
        this.updateCartLoyaltyBox();
    }

    static toggleSavedCustomersPanel() {
        const panel = document.getElementById('panelSavedCustomers');
        if (panel && panel.style.display !== 'none') {
            this.closeSavedCustomersPanel();
        } else {
            this.openSavedCustomersPanel();
        }
    }

    static updateSavedCustomersLastUpdatedUI() {
        const timeEl = document.getElementById('savedCustLastUpdated');
        if (!timeEl) return;
        const lastUpdated = PosStorage.getCustomersLastUpdated();
        if (!lastUpdated) {
            timeEl.textContent = '--';
            return;
        }
        try {
            const date = new Date(lastUpdated);
            if (isNaN(date.getTime())) {
                timeEl.textContent = lastUpdated;
                return;
            }
            const isKm = (I18nManager.getLang() === 'km');
            timeEl.textContent = date.toLocaleTimeString(isKm ? 'km-KH' : 'en-US', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: true
            });
        } catch (e) {
            timeEl.textContent = lastUpdated;
        }
    }

    static handleSavedCustomersSearch(query) {
        clearTimeout(this.savedCustDebounceTimer);
        this.savedCustDebounceTimer = setTimeout(() => {
            this.savedCustQuery = (query || '').trim().toLowerCase();
            this.renderSavedCustomersList(true);
        }, 120);
    }

    static setSavedCustomersTab(tab) {
        this.savedCustActiveTab = tab || 'all';
        this.renderSavedCustomersList(true);
    }

    static async refreshSavedCustomersList(forceApi = false) {
        const loadingBox = document.getElementById('savedCustLoading');
        const noMatchBox = document.getElementById('savedCustNoMatch');
        const itemsBox = document.getElementById('savedCustItems');

        const currentData = PosStorage.getCustomers();
        const hasExisting = currentData?.customers?.length > 0;
        if (!hasExisting && loadingBox) {
            loadingBox.style.display = 'block';
            if (noMatchBox) noMatchBox.style.display = 'none';
            if (itemsBox) itemsBox.style.display = 'none';
        }

        try {
            const res = await PosApi.syncCustomers();
            if (res && res.success) {
                this.updateSavedCustomersLastUpdatedUI();
                if (forceApi) {
                    this.showToast('success', (I18nManager.t('savedCustomersTitle') || 'Customers') + ' ' + (I18nManager.t('refresh') || 'updated'));
                }
            }
        } catch (e) {
            console.warn('Customer sync offline / failed, using local cache:', e);
        } finally {
            if (loadingBox) loadingBox.style.display = 'none';
            if (itemsBox) itemsBox.style.display = 'flex';
            this.renderSavedCustomersList(true);
        }
    }

    static filterAndSortCustomers() {
        const data = PosStorage.getCustomers();
        const customers = Array.isArray(data.customers) ? data.customers : [];
        const vehicles = Array.isArray(data.vehicles) ? data.vehicles : [];

        const vehicleMap = new Map();
        vehicles.forEach(v => {
            const cid = v.customer_id;
            if (!vehicleMap.has(cid)) vehicleMap.set(cid, []);
            vehicleMap.get(cid).push(v);
        });

        let enriched = customers.map(c => {
            return {
                ...c,
                vehicles: vehicleMap.get(c.id) || []
            };
        });

        const q = this.savedCustQuery;
        if (q) {
            enriched = enriched.filter(c => {
                const matchName = (c.name || '').toLowerCase().includes(q);
                const matchPhone = (c.phone || '').toLowerCase().includes(q);
                const matchVehicle = c.vehicles.some(v =>
                    (v.plate_number || '').toLowerCase().includes(q) ||
                    (v.make_model || '').toLowerCase().includes(q) ||
                    (v.vehicle_type || '').toLowerCase().includes(q)
                );
                return matchName || matchPhone || matchVehicle;
            });
        }

        const tab = this.savedCustActiveTab || 'all';
        if (tab === 'vip') {
            enriched = enriched.filter(c => {
                const lvl = (c.membership_level || '').toLowerCase();
                return lvl === 'vip' || lvl === 'gold' || (c.name || '').toLowerCase().includes('vip');
            });
        } else if (tab === 'platinum') {
            enriched = enriched.filter(c => (c.membership_level || '').toLowerCase() === 'platinum');
        } else if (tab === 'standard') {
            enriched = enriched.filter(c => (c.membership_level || '').toLowerCase() === 'standard');
        } else if (tab === 'vehicles') {
            enriched = enriched.filter(c => c.vehicles && c.vehicles.length > 0);
        }

        // Sort: recent customers first (by total_visits DESC, then ID DESC)
        enriched.sort((a, b) => {
            const visitsA = parseInt(a.total_visits || 0);
            const visitsB = parseInt(b.total_visits || 0);
            if (visitsB !== visitsA) return visitsB - visitsA;
            return (b.id || 0) - (a.id || 0);
        });

        this.savedCustFilteredList = enriched;
        return enriched;
    }

    static renderSavedCustomersList(resetScroll = true) {
        const listWrap = document.getElementById('savedCustListWrap');
        const itemsBox = document.getElementById('savedCustItems');
        const noMatch = document.getElementById('savedCustNoMatch');
        const loadMoreIndicator = document.getElementById('savedCustLoadMore');

        if (resetScroll) {
            this.savedCustRenderedCount = 0;
            if (listWrap) listWrap.scrollTop = 0;
            if (itemsBox) itemsBox.innerHTML = '';
        }

        const data = PosStorage.getCustomers();
        const totalInCache = (data.customers || []).length;

        if (totalInCache === 0) {
            if (noMatch) {
                noMatch.style.display = 'block';
                noMatch.textContent = I18nManager.t('noSavedCustomers') || 'No saved customers found';
            }
            if (itemsBox) itemsBox.style.display = 'none';
            if (loadMoreIndicator) loadMoreIndicator.style.display = 'none';
            return;
        }

        // Update Tab Counts
        const allCusts = (data.customers || []);
        const countAllEl = document.getElementById('countCustAll');
        if (countAllEl) countAllEl.textContent = allCusts.length;
        const countVipEl = document.getElementById('countCustVip');
        if (countVipEl) {
            countVipEl.textContent = allCusts.filter(c => {
                const lvl = (c.membership_level || '').toLowerCase();
                return lvl === 'vip' || lvl === 'gold' || (c.name || '').toLowerCase().includes('vip');
            }).length;
        }
        const countPlatinumEl = document.getElementById('countCustPlatinum');
        if (countPlatinumEl) {
            countPlatinumEl.textContent = allCusts.filter(c => (c.membership_level || '').toLowerCase() === 'platinum').length;
        }

        const filtered = this.filterAndSortCustomers();

        if (filtered.length === 0) {
            if (noMatch) {
                noMatch.style.display = 'block';
                const noCustActions = document.getElementById('noMatchQuickActions');
                const lblPlate = document.getElementById('lblUseAsPlate');
                const lblReg = document.getElementById('lblRegisterNewPlate');
                if (this.savedCustQuery && this.savedCustQuery.length >= 2) {
                    if (noCustActions) noCustActions.style.display = 'flex';
                    if (lblPlate) lblPlate.textContent = `Use "${this.savedCustQuery.toUpperCase()}" as Walk-in`;
                    if (lblReg) lblReg.textContent = `+ Register "${this.savedCustQuery}"`;
                } else {
                    if (noCustActions) noCustActions.style.display = 'none';
                }
            }
            if (itemsBox) itemsBox.style.display = 'none';
            if (loadMoreIndicator) loadMoreIndicator.style.display = 'none';
            return;
        } else {
            if (noMatch) noMatch.style.display = 'none';
            if (itemsBox) itemsBox.style.display = 'flex';
        }

        this.renderSavedCustomersBatch();
    }

    static renderSavedCustomersBatch() {
        const itemsBox = document.getElementById('savedCustItems');
        const loadMoreIndicator = document.getElementById('savedCustLoadMore');
        if (!itemsBox) return;

        const total = this.savedCustFilteredList.length;
        if (this.savedCustRenderedCount >= total) {
            if (loadMoreIndicator) loadMoreIndicator.style.display = 'none';
            return;
        }

        const nextBatch = this.savedCustFilteredList.slice(
            this.savedCustRenderedCount,
            this.savedCustRenderedCount + this.savedCustBatchSize
        );

        let html = '';
        const isKm = (I18nManager.getLang() === 'km');

        nextBatch.forEach(c => {
            const custId = c.id;
            const plainName = this.stripHtml(c.name || 'Customer') || 'Customer';
            const name = this.escapeHtml(plainName);
            const initials = this.getCustomerInitials(plainName);
            const phone = this.escapeHtml(c.phone || '');
            const points = parseInt(c.loyalty_points || 0);
            const level = (c.membership_level || 'standard').toLowerCase();
            const visits = parseInt(c.total_visits || 0);
            const vehCount = c.vehicles ? c.vehicles.length : 0;
            const isExpanded = this.savedCustExpandedVehicles.has(custId);

            const isVip = (level === 'gold' || level === 'vip' || plainName.toLowerCase().includes('vip'));
            const isPlatinum = (level === 'platinum');
            let avatarClass = '';
            if (isPlatinum) avatarClass = 'avatar-platinum';
            else if (isVip) avatarClass = 'avatar-vip';

            let tierClass = 'tier-standard';
            let tierIcon = 'fa-shield-halved';
            let tierLabel = c.membership_level || 'Standard';
            if (level === 'platinum') {
                tierClass = 'tier-platinum';
                tierIcon = 'fa-gem';
                tierLabel = 'Platinum';
            } else if (isVip) {
                tierClass = 'tier-gold';
                tierIcon = 'fa-crown';
                tierLabel = 'VIP';
            } else {
                tierClass = 'tier-standard';
                tierIcon = 'fa-shield-halved';
                tierLabel = 'Standard';
            }

            const tierHtml = `<span class="tier-pill ${tierClass}"><i class="fa-solid ${tierIcon}"></i> ${this.escapeHtml(tierLabel)}</span>`;
            const pointsHtml = (points > 0)
                ? `<span class="points-pill"><i class="fa-solid fa-star"></i> ${points} pts</span>`
                : '';
            const visitsHtml = (visits > 0)
                ? `<span class="visit-badge"><i class="fa-solid fa-car"></i> ${visits} ${isKm ? 'លើក' : 'visits'}</span>`
                : '';

            let chipsHtml = '';
            let detailHtml = '';

            if (vehCount > 0) {
                const firstVeh = c.vehicles[0];
                const firstPlate = this.escapeHtml(firstVeh.plate_number || '');
                const firstVtype = this.escapeHtml(firstVeh.vehicle_type || 'small_car');
                let firstIcon = 'fa-car';
                if (firstVtype === 'motorbike') firstIcon = 'fa-motorcycle';
                else if (firstVtype === 'van_truck') firstIcon = 'fa-truck';
                else if (firstVtype === 'suv_pickup') firstIcon = 'fa-truck-pickup';

                chipsHtml = `
                    <button type="button" class="cust-vehicle-chip"
                        data-plate="${firstPlate}"
                        data-vtype="${firstVtype}"
                        data-name="${name}"
                        data-phone="${phone}"
                        data-cid="${custId}"
                        data-vid="${firstVeh.id}"
                        title="${firstPlate}">
                        <i class="fa-solid ${firstIcon}"></i>
                        <span>${firstPlate}</span>
                    </button>
                `;

                if (vehCount > 1) {
                    chipsHtml += `
                        <button type="button" class="btn-toggle-vehicles" data-cust-id="${custId}" title="View all ${vehCount} vehicles">
                            <i class="fa-solid ${isExpanded ? 'fa-chevron-up' : 'fa-chevron-down'}"></i>
                            <span>+${vehCount - 1}</span>
                        </button>
                    `;
                }

                c.vehicles.forEach(v => {
                    const plate = this.escapeHtml(v.plate_number || '');
                    const vtype = this.escapeHtml(v.vehicle_type || 'small_car');
                    const model = this.escapeHtml(v.make_model || '');
                    const color = this.escapeHtml(v.color || '');

                    let vtypeLabel = vtype;
                    if (vtype === 'small_car') vtypeLabel = isKm ? 'ឡានតូច' : 'Small Car';
                    else if (vtype === 'suv_pickup') vtypeLabel = isKm ? 'ឡានធំ/SUV' : 'SUV/Pickup';
                    else if (vtype === 'motorbike') vtypeLabel = isKm ? 'ម៉ូតូ' : 'Motorbike';
                    else if (vtype === 'van_truck') vtypeLabel = isKm ? 'ឡានដឹក' : 'Van/Truck';

                    detailHtml += `
                        <div class="vehicle-detail-row">
                            <div class="vehicle-detail-info">
                                <span class="vehicle-detail-plate">${plate}</span>
                                <span class="vehicle-detail-vtype">${this.escapeHtml(vtypeLabel)}</span>
                                ${model || color ? `<span class="vehicle-detail-extra">${model}${color ? ` (${color})` : ''}</span>` : ''}
                            </div>
                            <button type="button" class="btn btn-sm btn-outline btn-select-vehicle-sub"
                                data-plate="${plate}"
                                data-vtype="${vtype}"
                                data-name="${name}"
                                data-phone="${phone}"
                                data-cid="${custId}"
                                data-vid="${v.id}">
                                ${I18nManager.t('selectVehicleBtn') || 'Select'}
                            </button>
                        </div>
                    `;
                });
            }

            html += `
                <div class="saved-cust-card" data-cust-id="${custId}">
                    <div class="saved-cust-row-main">
                        <div class="saved-cust-avatar ${avatarClass}">${initials}</div>
                        <div class="saved-cust-info">
                            <div class="saved-cust-name-row">
                                <span class="saved-cust-name" title="${name}">${name}</span>
                                ${tierHtml}
                                ${pointsHtml}
                            </div>
                            <div class="saved-cust-meta-row">
                                ${phone ? `<span class="saved-cust-phone"><i class="fa-solid fa-phone"></i> ${phone}</span>` : ''}
                                ${visitsHtml}
                            </div>
                        </div>
                        <div class="saved-cust-vehicles">
                            ${chipsHtml}
                        </div>
                    </div>
                    ${(isExpanded && detailHtml) ? `
                        <div class="cust-vehicles-detail">
                            ${detailHtml}
                        </div>
                    ` : ''}
                </div>
            `;
        });

        itemsBox.insertAdjacentHTML('beforeend', html);
        this.savedCustRenderedCount += nextBatch.length;

        if (loadMoreIndicator) {
            loadMoreIndicator.style.display = (this.savedCustRenderedCount < total) ? 'block' : 'none';
        }
    }

    static async handleSaveNewCustomer() {
        const plate = document.getElementById('newCustPlate').value.trim().toUpperCase();
        const name = document.getElementById('newCustName').value.trim() || `Customer (${plate})`;
        const phone = document.getElementById('newCustPhone').value.trim();
        const vtype = document.getElementById('newCustVehicleType').value;
        const model = document.getElementById('newCustModel').value.trim();
        const color = document.getElementById('newCustColor').value.trim();

        if (!plate) {
            const isKm = (I18nManager.getLang() === 'km');
            alert(isKm ? 'សូមបញ្ចូលស្លាកលេខរថយន្ត (Plate number is required)' : 'Please enter a vehicle plate number (សូមបញ្ចូលស្លាកលេខរថយន្ត)');
            document.getElementById('newCustPlate')?.focus();
            return;
        }

        if (!phone) {
            const isKm = (I18nManager.getLang() === 'km');
            alert(isKm 
                ? 'សូមបញ្ចូលលេខទូរស័ព្ទដើម្បីចុះឈ្មោះអតិថិជន។ (Phone number is required)'
                : 'Phone number is required to register a customer profile. (សូមបញ្ចូលលេខទូរស័ព្ទដើម្បីចុះឈ្មោះអតិថិជន។)');
            document.getElementById('newCustPhone')?.focus();
            return;
        }

        const msgConsentVal = document.querySelector('input[name="newCustMsgPermission"]:checked')?.value || 'yes';
        const msgPermission = msgConsentVal === 'yes' ? 1 : 0;

        const newCustData = {
            customer_name: name,
            customer_phone: phone,
            plate_number: plate,
            vehicle_type: vtype,
            make_model: model,
            color: color,
            message_permission: msgPermission
        };

        try {
            const res = await PosApi.addCustomerVehicle(newCustData);
            this.selectCustomer(plate, name, phone, vtype, res.customer_id, res.vehicle_id);
            // Refresh customers cache
            PosApi.syncCustomers().catch(() => { });
        } catch (e) {
            console.error('Save customer error:', e);
            if (e && (e.error === 'PHONE_REQUIRED' || (e.message && e.message.includes('Phone')))) {
                alert(e.message || 'Phone number is required to register a customer profile.');
                return;
            }
            // If offline, still select customer locally
            this.selectCustomer(plate, name, phone, vtype);
        }

        document.getElementById('modalCustomer').classList.remove('open');
    }

    // ========================================================
    // CHECKOUT & PAYMENTS
    // ========================================================
    static showSaleBlockedNotice(message, isDayClosed = false) {
        if (isDayClosed || (message && String(message).toLowerCase().includes('closed'))) {
            this.isDayClosed = true;
        }

        // Close payment modals so user remains on register screen with cart intact
        document.getElementById('modalPayment')?.classList.remove('open');
        document.getElementById('modalPayOrder')?.classList.remove('open');

        // Re-enable action buttons
        const btnPay = document.getElementById('btnConfirmPaymentAndPrint');
        if (btnPay) {
            btnPay.disabled = false;
            btnPay.innerHTML = `<i class="fa-solid fa-print"></i> ${I18nManager.t('confirmPayment') || 'Complete & Print'}`;
        }
        const btnCheckout = document.getElementById('btnOpenCheckout');
        if (btnCheckout) {
            btnCheckout.disabled = false;
        }

        // Display clear red warning banner at top of POS catalog
        const alertBox = document.getElementById('posNoticeAlert');
        const alertContent = document.getElementById('posNoticeAlertContent');
        if (alertBox && alertContent) {
            alertBox.className = 'alert alert-danger';
            alertBox.style.display = 'flex';
            const icon = this.isDayClosed ? 'fa-lock' : 'fa-ban';
            const title = this.isDayClosed ? (I18nManager.t('dayAlreadyClosed') || 'Day Closed') : (I18nManager.t('actionBlocked') || 'Action Not Allowed');
            alertContent.innerHTML = `
                <i class="fa-solid ${icon}" style="font-size: 1.25rem; color: #dc2626; flex-shrink: 0;"></i>
                <div>
                    <strong>${this.escapeHtml(title)}:</strong> ${this.escapeHtml(message)}
                </div>
            `;
            alertBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }

        alert(message);
    }

    static openPaymentWithMethod(method) {
        if (method === 'card') {
            const msg = (typeof I18nManager !== 'undefined' ? I18nManager.t('cardPaymentDisabled') : null) || 'Card payments are currently disabled on this terminal. Please select Cash or Bank Transfer (ABA / KHQR).';
            this.showCartToast(msg);
            alert(msg);
            return;
        }
        if (!this.cart || this.cart.length === 0) {
            this.showCartToast("Cart is empty. Add services or products first.");
            return;
        }
        this.openPaymentModal();
        if (method) {
            setTimeout(() => {
                this.switchPaymentMethod(method);
            }, 60);
        }
    }

    static toggleFullscreen() {
        if (!document.fullscreenElement) {
            document.documentElement.requestFullscreen().catch(() => { });
        } else {
            document.exitFullscreen().catch(() => { });
        }
    }

    static async openPaymentModal() {
        if (!this.isDeviceAuthorized) {
            this.handleDeviceUnauthorized(this.lastDeviceErrorCode || 'DEVICE_BLOCKED', 'This terminal is not authorized. The device key was revoked or deleted in the Back Office.');
            return;
        }

        if (!this.cart || this.cart.length === 0) {
            this.showCartToast('Cart is empty. Add services or products first.');
            return;
        }

        if (this.isDayClosed || this.isDayLocked) {
            this.showSaleBlockedNotice(I18nManager.t('salesBlockedDayClosed') || 'Register is closed for today! New sales are blocked until reopened by a manager.', true);
            return;
        }

        if (this.currentUser?.role === 'cashier' && !this.activeShift) {
            this.showStartShiftModal();
            return;
        }

        // Validate Customer Intake (License plate required for wash services)
        const hasServices = (this.cart || []).some(it => it.type === 'service');
        if (this.cartContainsServices() && !this.hasRegisteredCustomer()) {
            this.requireRegisteredCustomerForServices();
            return;
        }
        const plateInp = document.getElementById('custPlateInput') || document.getElementById('custSearchInput');
        let rawPlate = (plateInp?.value || this.currentCustomer?.plate || '').trim().toUpperCase();

        if (hasServices && (!rawPlate || rawPlate.length < 2 || rawPlate === 'WALK-IN')) {
            const plateRes = await this.promptVehiclePlate(this.selectedVehicleType || 'small_car');
            if (!plateRes || !plateRes.plate) {
                return; // Cashier cancelled plate entry
            }
            rawPlate = plateRes.plate;
            if (plateInp) plateInp.value = rawPlate;
            if (plateRes.vehicleType && plateRes.vehicleType !== this.selectedVehicleType) {
                this.selectedVehicleType = plateRes.vehicleType;
                this.updateVehicleTypeUI(plateRes.vehicleType);
            }
        } else if (!hasServices && (!rawPlate || rawPlate.length < 2)) {
            rawPlate = 'RETAIL';
        }

        // Clear validation message & error highlight
        const msgEl = document.getElementById('intakeValidationMsg');
        if (msgEl) msgEl.style.display = 'none';
        if (plateInp) plateInp.classList.remove('has-error');

        // Customer Name defaults to 'Walk-in Guest' if empty
        const nameInp = document.getElementById('custNameInput');
        const phoneInp = document.getElementById('custPhoneInput');
        const custName = (nameInp?.value || '').trim() || (this.currentCustomer?.name && this.currentCustomer.name !== 'Customer' ? this.currentCustomer.name : 'Walk-in Guest');
        const custPhone = (phoneInp?.value || '').trim() || (this.currentCustomer?.phone || '');

        this.currentCustomer = {
            ...(this.currentCustomer || {}),
            plate: rawPlate,
            name: custName,
            phone: custPhone,
            vehicle_type: this.selectedVehicleType
        };

        const totals = this.calculateTotals();
        const visitOutstanding = this.getVisitOutstandingAmount();
        const amountDue = totals.totalUsd + visitOutstanding;
        document.getElementById('payModalTotalUsd').textContent = `$${amountDue.toFixed(2)}`;
        document.getElementById('payModalTotalKhr').textContent = `${Math.round(amountDue * totals.exchangeRate).toLocaleString()} ៛`;

        // Update Duty Staff Summary inside modal (Task 5: Consolidated display from Cart)
        const hasWash = this.cart.some(it => it.type === 'service' && !this.isMechanicalService(it));
        const hasMechanical = this.cart.some(it => it.type === 'service' && this.isMechanicalService(it));
        const wSelect = document.getElementById('cartWasherSelect');
        const mSelect = document.getElementById('cartMechanicSelect');
        const wText = (wSelect && wSelect.selectedIndex > 0) ? wSelect.options[wSelect.selectedIndex].text : '';
        const mText = (mSelect && mSelect.selectedIndex > 0) ? mSelect.options[mSelect.selectedIndex].text : '';
        let crewDesc = [];
        if (hasWash && wText && !wText.includes('--')) crewDesc.push(`Washer: ${wText}`);
        if (hasMechanical && mText && !mText.includes('--')) crewDesc.push(`Mechanic: ${mText}`);
        const crewNamesEl = document.getElementById('payModalCrewNames');
        if (crewNamesEl) {
            crewNamesEl.textContent = crewDesc.length ? crewDesc.join(' | ') : 'Queue automatic dispatch';
        }

        // Hide payment modal alert on open
        const payAlert = document.getElementById('payModalAlert');
        if (payAlert) payAlert.style.display = 'none';

        // Reset slip upload
        this.currentBankSlipBase64 = null;
        const slipFileInp = document.getElementById('bankSlipFileInput');
        if (slipFileInp) slipFileInp.value = '';
        const slipPreviewImg = document.getElementById('bankSlipPreviewImg');
        if (slipPreviewImg) slipPreviewImg.src = '';
        const slipPreviewContainer = document.getElementById('bankSlipPreviewContainer');
        if (slipPreviewContainer) slipPreviewContainer.style.display = 'none';
        const triggerBtn = document.getElementById('btnTriggerSlipCapture');
        if (triggerBtn) triggerBtn.style.display = 'inline-flex';

        // Check if bank account is configured in Back Office Settings (Requirement 1)
        const settings = this.getSettings();
        const hasBank = !!((settings.aba_account_num && settings.aba_account_num.trim()) || (settings.aba_account_name && settings.aba_account_name.trim()));
        const tabAba = document.getElementById('payTabAba');
        const tabKhqr = document.getElementById('payTabKhqr');
        const noBankNotice = document.getElementById('noBankNotice');

        if (tabAba) tabAba.style.display = hasBank ? '' : 'none';
        if (tabKhqr) tabKhqr.style.display = hasBank ? '' : 'none';
        if (noBankNotice) noBankNotice.style.display = hasBank ? 'none' : 'flex';

        // Reset loyalty redemption if not already applied in cart
        if (!this.pointsApplied) {
            this.pointsToRedeem = 0;
            this.pointsDiscountUsd = 0;
        }

        const cust = this.currentCustomer;
        let custPoints = this.getCustomerPoints();
        this.currentCustomerPoints = custPoints;

        const isKm = (I18nManager.getLang() === 'km');
        const loyaltySection = document.getElementById('payModalLoyaltySection');
        const pointsBalEl = document.getElementById('payModalPointsBalance');
        const pointsUsdEl = document.getElementById('payModalPointsUsd');
        const pointsHintEl = document.getElementById('payModalPointsHint');
        const appliedBanner = document.getElementById('payModalPointsAppliedBanner');
        const appliedText = document.getElementById('payModalPointsAppliedText');
        const btnUse = document.getElementById('btnUsePoints');

        if (cust && cust.customer_id && custPoints > 0) {
            if (loyaltySection) loyaltySection.style.display = 'block';
            if (pointsBalEl) pointsBalEl.textContent = `${custPoints} ${isKm ? 'ពិន្ទុ' : 'pts'}`;
            if (pointsUsdEl) pointsUsdEl.textContent = `($${(custPoints / 10).toFixed(2)})`;
            if (pointsHintEl) {
                pointsHintEl.textContent = isKm ? '10 ពិន្ទុ = $1.00 (អាចប្រើបានគ្រប់ចំនួនពិន្ទុ)' : '10 pts = $1.00 (Any amount can be used)';
            }
            if (this.pointsToRedeem > 0) {
                if (appliedBanner) appliedBanner.style.display = 'flex';
                if (appliedText) {
                    appliedText.textContent = isKm
                        ? `បានកាត់បន្ថយ ${this.pointsToRedeem} ពិន្ទុ (-$${this.pointsDiscountUsd.toFixed(2)})`
                        : `Applied ${this.pointsToRedeem} pts discount (-$${this.pointsDiscountUsd.toFixed(2)})`;
                }
                if (btnUse) btnUse.style.display = 'none';
            } else {
                if (appliedBanner) appliedBanner.style.display = 'none';
                if (btnUse) btnUse.style.display = 'inline-flex';
            }
        } else {
            if (loyaltySection) loyaltySection.style.display = 'none';
        }

        // Reset payment method to cash
        this.switchPaymentMethod('cash');
        document.getElementById('cashTenderInput').value = amountDue.toFixed(2);
        this.calculateChange();

        document.getElementById('modalPayment').classList.add('open');
    }

    static switchPaymentMethod(method) {
        if (method === 'card') {
            const msg = (typeof I18nManager !== 'undefined' ? I18nManager.t('cardPaymentDisabled') : null) || 'Card payments are currently disabled on this terminal. Please select Cash or Bank Transfer (ABA / KHQR).';
            this.showPaymentModalError(msg);
            method = 'cash';
        }
        const settings = this.getSettings();
        const hasBank = !!((settings.aba_account_num && settings.aba_account_num.trim()) || (settings.aba_account_name && settings.aba_account_name.trim()));

        // If no bank account is configured, ABA and KHQR are not available (Requirement 1)
        if (!hasBank && (method === 'aba' || method === 'khqr')) {
            method = 'cash';
        }

        this.paymentMethod = method;

        // Update active tab buttons
        document.querySelectorAll('.payment-tabs .pay-tab').forEach(b => {
            b.classList.toggle('active', b.getAttribute('data-method') === method);
        });

        const paneCash = document.getElementById('payPaneCash');
        const paneAba = document.getElementById('payPaneAba');
        const paneKhqr = document.getElementById('payPaneKhqr');
        const slipContainer = document.getElementById('bankSlipUploadContainer');

        if (paneCash) paneCash.style.display = (method === 'cash') ? 'flex' : 'none';
        if (paneAba) paneAba.style.display = (method === 'aba') ? 'flex' : 'none';
        if (paneKhqr) paneKhqr.style.display = (method === 'khqr') ? 'flex' : 'none';
        if (slipContainer) slipContainer.style.display = (method === 'aba' || method === 'khqr') ? 'block' : 'none';

        if (method === 'aba') {
            const numEl = document.getElementById('abaAccNum');
            const nameEl = document.getElementById('abaAccName');
            if (numEl) numEl.textContent = settings.aba_account_num || '';
            if (nameEl) nameEl.textContent = settings.aba_account_name || '';
        } else if (method === 'khqr') {
            const khqrImgEl = document.getElementById('khqrImageElement');
            const khqrIconEl = document.getElementById('khqrDefaultIcon');
            const khqrSrc = PosStorage.getKhqrDataUri() || this.resolveAssetUrl(settings.khqr_url || settings.khqr_image);
            if (khqrSrc && khqrImgEl) {
                khqrImgEl.src = khqrSrc;
                khqrImgEl.style.display = 'block';
                if (khqrIconEl) khqrIconEl.style.display = 'none';
            } else {
                if (khqrImgEl) khqrImgEl.style.display = 'none';
                if (khqrIconEl) khqrIconEl.style.display = 'block';
            }
        }
    }

    static setCashTender(amountUsd) {
        document.getElementById('cashTenderInput').value = amountUsd.toFixed(2);
        this.calculateChange();
    }

    static setCashTenderKhr(amountKhr) {
        const totals = this.calculateTotals();
        const usdVal = (amountKhr / totals.exchangeRate);
        document.getElementById('cashTenderInput').value = usdVal.toFixed(2);
        this.calculateChange();
    }

    static calculateChange() {
        const totals = this.calculateTotals();
        const payableUsd = totals.totalUsd + this.getVisitOutstandingAmount();
        const tendered = parseFloat(document.getElementById('cashTenderInput').value) || 0;
        const changeUsd = Math.max(0, tendered - payableUsd);
        const changeKhr = Math.round(changeUsd * totals.exchangeRate);

        document.getElementById('payChangeUsd').textContent = `$${changeUsd.toFixed(2)}`;
        document.getElementById('payChangeKhr').textContent = `${changeKhr.toLocaleString()} ៛`;
    }

    static getVisitOutstandingAmount() {
        if (!this.visitAddContext || String(this.visitAddContext.payment_status || '').toLowerCase() !== 'unpaid') {
            return 0;
        }
        return Math.max(0, Number(this.visitAddContext.outstanding_usd) || 0);
    }

    static handleUseLoyaltyPoints() {
        const custPoints = this.getCustomerPoints();
        if (custPoints <= 0) return;

        this.pointsApplied = true;
        this.renderCart();
        this.updatePaymentModalTotals();
    }

    static handleCancelUseLoyaltyPoints() {
        this.pointsApplied = false;
        this.pointsToRedeem = 0;
        this.pointsDiscountUsd = 0;
        this.renderCart();
        this.updatePaymentModalTotals();
    }

    static updatePaymentModalTotals() {
        const totals = this.calculateTotals();
        const payableUsd = totals.totalUsd + this.getVisitOutstandingAmount();
        const payableKhr = Math.round(payableUsd * totals.exchangeRate);

        const usdEl = document.getElementById('payModalTotalUsd');
        const khrEl = document.getElementById('payModalTotalKhr');
        if (usdEl) usdEl.textContent = `$${payableUsd.toFixed(2)}`;
        if (khrEl) khrEl.textContent = `${payableKhr.toLocaleString()} ៛`;

        const isKm = (I18nManager.getLang() === 'km');
        const appliedBanner = document.getElementById('payModalPointsAppliedBanner');
        const appliedText = document.getElementById('payModalPointsAppliedText');
        const btnUse = document.getElementById('btnUsePoints');
        const pointsBalEl = document.getElementById('payModalPointsBalance');
        const pointsHintEl = document.getElementById('payModalPointsHint');

        const custPoints = this.getCustomerPoints();
        if (pointsBalEl && custPoints > 0) {
            pointsBalEl.textContent = `${custPoints} ${isKm ? 'ពិន្ទុ' : 'pts'}`;
        }
        if (pointsHintEl) {
            pointsHintEl.textContent = isKm ? '10 ពិន្ទុ = $1.00 (អាចប្រើបានគ្រប់ចំនួនពិន្ទុ)' : '10 pts = $1.00 (Any amount can be used)';
        }

        if (this.pointsToRedeem > 0) {
            if (appliedBanner) appliedBanner.style.display = 'flex';
            if (appliedText) {
                appliedText.textContent = isKm
                    ? `បានកាត់បន្ថយ ${this.pointsToRedeem} ពិន្ទុ (-$${this.pointsDiscountUsd.toFixed(2)})`
                    : `Applied ${this.pointsToRedeem} pts discount (-$${this.pointsDiscountUsd.toFixed(2)})`;
            }
            if (btnUse) btnUse.style.display = 'none';
        } else {
            if (appliedBanner) appliedBanner.style.display = 'none';
            if (btnUse) btnUse.style.display = 'inline-flex';
        }

        if (this.paymentMethod === 'cash') {
            const cashTender = document.getElementById('cashTenderInput');
            if (cashTender) {
                cashTender.value = payableUsd.toFixed(2);
                this.calculateChange();
            }
        }
    }

    static populateCrewDropdowns() {
        const catalog = PosStorage.getCatalog();
        if (!catalog) return;

        const wSelect = document.getElementById('selectDutyWasher');
        const mSelect = document.getElementById('selectDutyMechanic');
        const cartWSelect = document.getElementById('cartWasherSelect');
        const cartMSelect = document.getElementById('cartMechanicSelect');

        const washers = catalog.washers || [];
        let wHtml = '<option value="">-- All Active Washers --</option>';
        (catalog.washers || []).forEach(w => {
            wHtml += `<option value="${w.id}">${this.escapeHtml(w.full_name)}</option>`;
        });

        let mHtml = '<option value="">-- Duty Mechanic --</option>';
        (catalog.mechanics || []).forEach(m => {
            mHtml += `<option value="${m.id}">${this.escapeHtml(m.full_name)}</option>`;
        });

        if (wSelect) wSelect.innerHTML = wHtml;
        if (mSelect) mSelect.innerHTML = mHtml;
        if (cartWSelect) cartWSelect.innerHTML = wHtml;
        if (cartMSelect) cartMSelect.innerHTML = mHtml;
    }

    /**
     * Submit Order (Online or Offline with Idempotency)
     */
    static isSubmittingPayment = false;

    static async handleConfirmPayment() {
        if (this.isSubmittingPayment) return;
        this.isSubmittingPayment = true;

        const btn = document.getElementById('btnConfirmPaymentAndPrint');
        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Processing...`;

        // Clear previous payment alert in modal
        const payAlert = document.getElementById('payModalAlert');
        if (payAlert) payAlert.style.display = 'none';

        // Block sales after day closing unless reopened by manager
        if (this.isDayClosed || this.isDayLocked) {
            this.lastPaymentError = 'Day Closed or Locked';
            this.isSubmittingPayment = false;
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> Complete & Print Receipt`;
            this.showPaymentModalError(I18nManager.t('salesBlockedDayClosed') || 'Register is closed for today! New sales are blocked until reopened by a manager.');
            return;
        }

        if (this.currentUser?.role === 'cashier' && !this.activeShift) {
            this.lastPaymentError = 'No Active Cashier Shift';
            this.isSubmittingPayment = false;
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> Complete & Print Receipt`;
            this.showStartShiftModal();
            return;
        }

        // Reject card payment if attempted
        if (this.paymentMethod === 'card') {
            this.isSubmittingPayment = false;
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> Complete & Print Receipt`;
            this.showPaymentModalError((typeof I18nManager !== 'undefined' ? I18nManager.t('cardPaymentDisabled') : null) || 'Card payments are currently disabled on this terminal. Please select Cash or Bank Transfer (ABA / KHQR).');
            return;
        }

        // Slip photo is advisory/optional; merchant phone statement verification is required for ABA and KHQR
        let paymentRef = '';
        let statementVerified = false;
        if (this.paymentMethod === 'aba') {
            paymentRef = (document.getElementById('abaRefInput')?.value || '').trim();
            statementVerified = !!document.getElementById('abaStatementVerifiedCheck')?.checked;
            if (!paymentRef || paymentRef.length < 4 || paymentRef.startsWith('TRX-')) {
                this.isSubmittingPayment = false;
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> Complete & Print Receipt`;
                this.showPaymentModalError('Please enter a genuine bank transaction reference (minimum 4 characters) from the merchant phone banking statement.');
                document.getElementById('abaRefInput')?.focus();
                return;
            }
            if (!statementVerified) {
                this.isSubmittingPayment = false;
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> Complete & Print Receipt`;
                this.showPaymentModalError('Please confirm that you have verified the payment on the store merchant phone banking app.');
                return;
            }
        } else if (this.paymentMethod === 'khqr') {
            paymentRef = (document.getElementById('khqrRefInput')?.value || document.getElementById('abaRefInput')?.value || '').trim();
            statementVerified = !!document.getElementById('khqrStatementVerifiedCheck')?.checked;
            if (!paymentRef || paymentRef.length < 4 || paymentRef.startsWith('TRX-')) {
                this.isSubmittingPayment = false;
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> Complete & Print Receipt`;
                this.showPaymentModalError('Please enter a genuine bank transaction reference (minimum 4 characters) from the merchant phone banking statement.');
                document.getElementById('khqrRefInput')?.focus();
                return;
            }
            if (!statementVerified) {
                this.isSubmittingPayment = false;
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> Complete & Print Receipt`;
                this.showPaymentModalError('Please confirm that you have verified the payment on the store merchant phone banking app.');
                return;
            }
        }

        const totals = this.calculateTotals();
        const customer = this.currentCustomer || {
            plate: '',
            name: 'Walk-in Guest',
            phone: '',
            vehicle_type: this.selectedVehicleType
        };

        // Ensure plate is present (already validated at intake, fallback check)
        let plate = (customer.plate || '').trim().toUpperCase();
        if (!plate) {
            const plateInp = document.getElementById('custPlateInput') || document.getElementById('custSearchInput');
            plate = (plateInp?.value || '').trim().toUpperCase();
        }
        if (!plate || plate.length < 2) {
            this.isSubmittingPayment = false;
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> Complete & Print Receipt`;
            this.showPaymentModalError('Vehicle plate number is required before collecting payment.');
            return;
        }
        customer.plate = plate;
        if (!customer.name) customer.name = 'Walk-in Guest';

        const mileage = parseInt(document.getElementById('cartMileageInput')?.value) || null;
        const nextOilMileage = parseInt(document.getElementById('cartNextOilMileageInput')?.value) || null;
        const nextOilDate = document.getElementById('cartNextOilDateInput')?.value || null;

        // Requirement 4: Empty cash must not count as paid in full; block payment when cash is less than total
        const payableUsd = Math.max(0, totals.totalUsd + this.getVisitOutstandingAmount());
        let tendered = payableUsd;
        let change = 0;
        if (this.paymentMethod === 'cash') {
            const rawTendered = document.getElementById('cashTenderInput').value.trim();
            if (rawTendered === '' || isNaN(parseFloat(rawTendered))) {
                this.isSubmittingPayment = false;
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> Complete & Print Receipt`;
                this.showPaymentModalError(I18nManager.t('cashTenderEmpty') || 'Please enter cash amount tendered');
                document.getElementById('cashTenderInput').focus();
                return;
            }
            tendered = parseFloat(rawTendered);
            if (tendered < (payableUsd - 0.009)) {
                this.isSubmittingPayment = false;
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> Complete & Print Receipt`;
                this.showPaymentModalError(I18nManager.t('cashTenderInsufficient') || 'Cash tendered is less than the total order amount');
                document.getElementById('cashTenderInput').focus();
                return;
            }
            change = Math.max(0, tendered - payableUsd);
        }

        // Requirement 1 & 3: Washers, Mechanics, and Repair Notes
        const selectedWasher = document.getElementById('selectDutyWasher')?.value || document.getElementById('cartWasherSelect')?.value;
        const selectedMechanic = document.getElementById('selectDutyMechanic')?.value || document.getElementById('cartMechanicSelect')?.value;
        const repairNotes = document.getElementById('cartRepairNotesInput')?.value.trim() || '';

        // Unique Idempotency Key
        const idempotencyKey = this.generateIdempotencyKey();

        const orderPayload = {
            idempotency_key: idempotencyKey,
            visit_add_to_order_id: this.visitAddContext ? this.visitAddContext.order_id : null,
            plate_number: customer.plate,
            customer_name: customer.name,
            customer_phone: customer.phone,
            vehicle_type: customer.vehicle_type || this.selectedVehicleType,
            customer_id: customer.customer_id,
            vehicle_id: customer.vehicle_id,
            appointment_id: this.currentAppointmentId || null,
            items: this.cart.map(it => ({
                id: it.service_id || it.product_id,
                service_id: it.service_id,
                product_id: it.product_id,
                type: it.type,
                name: it.name_en,
                price_usd: it.price_usd,
                qty: it.qty,
                is_member_benefit: it.is_member_benefit || false,
                is_upsell: it.is_upsell || false,
                offer_price_usd: it.offer_price_usd !== undefined ? it.offer_price_usd : null
            })),
            loyalty_reward_given: this.loyaltyRewardGiven,
            loyalty_reward_name: this.activeLoyaltyReward ? this.activeLoyaltyReward.reward_name : null,
            discount_usd: totals.discountUsd,
            points_redeemed: this.pointsToRedeem || 0,
            points_discount_usd: this.pointsDiscountUsd || 0.00,
            status: 'waiting',
            is_paid: 1,
            payment_status: 'paid',
            payment_method: this.paymentMethod,
            amount_tendered_usd: tendered,
            change_usd: change,
            payment_ref: paymentRef,
            statement_verified: statementVerified ? 1 : 0,
            current_mileage: mileage,
            next_oil_mileage: nextOilMileage,
            next_oil_date: nextOilDate,
            repair_notes: repairNotes,
            staff_id: this.currentUser?.id || null,
            slip_base64: (this.currentBankSlipBase64 && (this.paymentMethod === 'aba' || this.paymentMethod === 'khqr')) ? this.currentBankSlipBase64 : null,
            manager_username: (this.cart.find(it => it.manager_override)?.manager_username) || null,
            manager_pin: (this.cart.find(it => it.manager_override)?.manager_pin) || null,
            washers: [],
            mechanics: []
        };

        let completedOrderRecord = null;

        try {
            // Attempt back office order submission
            const res = await PosApi.createOrder(orderPayload, idempotencyKey);
            if (res.success) {
                const finalTotalUsd = (res.order?.total_usd !== undefined) ? parseFloat(res.order.total_usd) : totals.totalUsd;
                const finalTotalKhr = (res.order?.total_khr !== undefined) ? parseInt(res.order.total_khr) : totals.totalKhr;

                completedOrderRecord = {
                    ...orderPayload,
                    id: res.order?.id || res.order_id,
                    order_number: res.order?.order_number || `ORD-${Date.now()}`,
                    status: res.order?.status || 'waiting',
                    payment_status: res.order?.payment_status || 'paid',
                    receipt_issued_at: res.order?.receipt_issued_at || new Date().toISOString().replace('T', ' ').substring(0, 19),
                    total_usd: finalTotalUsd,
                    total_khr: finalTotalKhr,
                    created_at: new Date().toISOString().replace('T', ' ').substring(0, 19),
                    cashier_name: this.currentUser?.full_name || 'Cashier',
                    synced: true
                };
                PosStorage.addSyncedOrder(completedOrderRecord);
            } else {
                throw new Error(res.message || 'Back office order failure');
            }
        } catch (err) {
            if (err.isOffline) {
                console.warn('Network offline, queuing order locally:', err);
                completedOrderRecord = {
                    ...orderPayload,
                    order_number: `ORD-OFFLINE-${Date.now().toString().slice(-6)}`,
                    total_usd: totals.totalUsd,
                    total_khr: totals.totalKhr,
                    created_at: new Date().toISOString().replace('T', ' ').substring(0, 19),
                    created_by_staff_id: this.currentUser?.id || null,
                    is_offline_sync: true,
                    cashier_name: this.currentUser?.full_name || 'Cashier',
                    synced: false
                };

                PosStorage.addPendingOrder(completedOrderRecord);
                PosStorage.addSyncedOrder(completedOrderRecord);
                this.updatePendingSyncBadge();

                alert('Network offline: Order saved safely on device and queued for automatic sync!');
            } else {
                // Server rejected the order (e.g. day closed, action not allowed, permission denied, out of stock)
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-print"></i> ${I18nManager.t('confirmPayment')}`;
                const errMsg = err.data?.message || err.message || 'Order could not be processed';
                this.lastPaymentError = errMsg;
                const isClosed = err.code === 'DAY_CLOSED' || err.data?.error === 'DAY_CLOSED' || errMsg.toLowerCase().includes('closed');
                this.showSaleBlockedNotice(errMsg, isClosed);
                return;
            }
        } finally {
            this.isSubmittingPayment = false;
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-print"></i> ${I18nManager.t('confirmPayment')}`;
        }

        // Close Payment Modal & Clear Cart
        document.getElementById('modalPayment').classList.remove('open');
        this.lastCompletedOrder = completedOrderRecord;
        this.clearCart();
        this.resetCustomer();
        if (document.getElementById('cartMileageInput')) document.getElementById('cartMileageInput').value = '';
        if (document.getElementById('cartNextOilMileageInput')) document.getElementById('cartNextOilMileageInput').value = '';
        if (document.getElementById('cartNextOilDateInput')) document.getElementById('cartNextOilDateInput').value = '';
        if (document.getElementById('cartRepairNotesInput')) document.getElementById('cartRepairNotesInput').value = '';
        if (document.getElementById('cartOilReminderBox')) document.getElementById('cartOilReminderBox').style.display = 'none';

        // Open 80mm Receipt Preview
        this.currentReceiptOrder = completedOrderRecord;
        this.renderReceipt(completedOrderRecord);
        document.getElementById('modalReceipt').classList.add('open');

        // Acknowledge electronic receipt receipt to backend
        if (completedOrderRecord && completedOrderRecord.payment_status === 'paid' && completedOrderRecord.synced) {
            this.sendReceiptAcknowledgement(completedOrderRecord.id, completedOrderRecord.order_number);
        }

        // Direct Silent Thermal Printing (Requirement 1, 2, 7)
        const cfg = PosConfig.get();
        if (cfg.printerDirectEnabled) {
            this.executeSilentPrint(completedOrderRecord);
        }
    }

    /**
     * Submit Order as Unpaid (Pay Later - Requirement 4 & New Checklist)
     */
    static isSubmittingPayLater = false;
    static lastCreatedOrderRecord = null;

    static async handlePayLaterOrder() {
        alert(I18nManager.t('payLaterDecommissioned') || 'Pay Later is permanently decommissioned. Payment must be confirmed before service admission.');
    }

    static showOrderSuccessModal(order, isOffline = false) {
        const modal = document.getElementById('modalOrderSuccess');
        if (!modal) {
            this.showAppAlert(`Order #${order.order_number} saved as Unpaid to Queue!`);
            return;
        }

        const numEl = document.getElementById('orderSuccessOrderNum');
        const plateEl = document.getElementById('orderSuccessPlate');
        const titleEl = document.getElementById('orderSuccessTitle');
        const msgEl = document.getElementById('orderSuccessMessage');

        if (numEl) numEl.textContent = order.order_number;
        if (plateEl) plateEl.textContent = order.plate_number;

        const isKm = (I18nManager.getLang() === 'km');
        if (titleEl) {
            titleEl.textContent = isKm ? 'រក្សាទុកជោគជ័យ' : 'Order Saved Successfully';
        }

        if (msgEl) {
            if (isOffline) {
                msgEl.innerHTML = isKm
                    ? `ការបញ្ជាទិញត្រូវបានរក្សាទុក <strong>លើឧបករណ៍ (Offline)</strong> ដោយជោគជ័យ ស្ថានភាព <strong>កំពុងរង់ចាំ</strong> និងរង់ចាំការបញ្ជូន។`
                    : `Order saved <strong>safely on device (Offline)</strong> with status <strong>Waiting</strong> and queued for sync.`;
            } else {
                msgEl.innerHTML = isKm
                    ? `ការបញ្ជាទិញត្រូវបានរក្សាទុកជា <strong>មិនទាន់បង់ប្រាក់</strong> ស្ថានភាព <strong>កំពុងរង់ចាំ</strong> និងបានបញ្ចូលក្នុងបញ្ជីការងារ។`
                    : `Order saved as <strong>Unpaid</strong> with status <strong>Waiting</strong> and added to the Job Queue.`;
            }
        }

        I18nManager.applyToDOM();
        modal.classList.add('open');
    }

    // ========================================================
    // 80MM CLEAN THERMAL RECEIPT & PRINT OUTPUTS
    // ========================================================
    static isPrintingDailyReport = false;
    static isPrintingWorkshopTicket = false;

    static renderReceipt(order, options = {}) {
        if (!order) {
            alert(I18nManager.t('noOrderToPrint') || 'No order selected to print');
            return;
        }

        this.isPrintingDailyReport = false;
        this.isPrintingWorkshopTicket = false;
        this.currentReceiptOrder = order;

        const isReprint = !!options.isReprint;
        const isCancelled = order.status === 'cancelled';
        const isUnpaid = (order.payment_status === 'unpaid' || order.status === 'unpaid') && !isCancelled;
        const settings = this.getSettings() || {};
        const rate = this.getExchangeRate();

        const isSettingOn = (val, defaultVal = true) => {
            if (val === undefined || val === null || val === '') return defaultVal;
            return val === '1' || val === 1 || val === true;
        };

        const rcptLang = settings.receipt_language || 'en';
        const getLbl = (key, fallbackKm, fallbackEn, fallbackBoth) => {
            if (settings['receipt_label_' + key]) return this.escapeHtml(settings['receipt_label_' + key]);
            if (rcptLang === 'km') return fallbackKm;
            if (rcptLang === 'en') return fallbackEn;
            return fallbackBoth;
        };

        // Update modal title and button visibility
        const modalTitle = document.querySelector('#modalReceipt h3');
        if (modalTitle) modalTitle.textContent = (rcptLang === 'km') ? 'វិក្កយបត្រ' : ((rcptLang === 'en') ? 'Receipt' : 'វិក្កយបត្រ / Receipt');
        const btnWasher = document.getElementById('btnPrintWasherReceipt');
        if (btnWasher) btnWasher.style.display = 'inline-flex';

        // 1. Logo
        const showLogo = isSettingOn(settings.receipt_show_logo, true);
        const logoSrc = PosStorage.getLogoDataUri() || this.resolveAssetUrl(settings.shop_logo_url || settings.shop_logo);
        const logoSizeClass = ' logo-' + (settings.receipt_logo_size || 'medium');
        const logoHtml = (showLogo && logoSrc) ? `
            <div class="receipt-logo-wrap">
                <img src="${logoSrc}" alt="Shop Logo" class="receipt-logo-img${logoSizeClass}">
            </div>
        ` : '';

        // 2. Shop Name (Respects Language Selection)
        const showShopName = isSettingOn(settings.receipt_show_shop_name, true);
        let shopNameHtml = '';
        if (showShopName) {
            if (rcptLang !== 'en') {
                shopNameHtml += `<div class="receipt-shop-name-km">${this.escapeHtml(settings.shop_name_km || 'សេវាកម្មលាងរថយន្ត')}</div>`;
            }
            if (rcptLang !== 'km') {
                shopNameHtml += `<div class="receipt-shop-name-en">${this.escapeHtml(settings.shop_name_en || 'Car Wash & Detailing')}</div>`;
            }
        }

        const showAddress = isSettingOn(settings.receipt_show_address, true);
        const shopAddressHtml = (showAddress && settings.shop_address) ? `<div class="receipt-shop-address">${this.escapeHtml(settings.shop_address)}</div>` : '';

        const showPhone = isSettingOn(settings.receipt_show_phone, true);
        const shopPhoneHtml = (showPhone && settings.shop_phone) ? `<div class="receipt-shop-phone">Tel: ${this.escapeHtml(settings.shop_phone)}</div>` : '';

        // Welcome Line & Extra Header Lines
        const welcomeLineHtml = (settings.receipt_welcome_line && settings.receipt_welcome_line.trim()) ? `<div class="receipt-welcome-line">${this.escapeHtml(settings.receipt_welcome_line.trim())}</div>` : '';
        const headerExtraHtml = (settings.receipt_header_extra && settings.receipt_header_extra.trim()) ? `<div class="receipt-extra-lines">${this.escapeHtml(settings.receipt_header_extra.trim()).replace(/\n/g, '<br>')}</div>` : '';

        // 3. Status Banners (Reprint, Cancelled, Unpaid)
        let bannersHtml = '';
        if (isReprint) {
            const reprintTitle = rcptLang === 'km' ? '*** ច្បាប់ចម្លង ***' : (rcptLang === 'en' ? '*** COPY / REPRINT ***' : '*** ច្បាប់ចម្លង / COPY / REPRINT ***');
            bannersHtml += `
                <div class="receipt-status-banner">
                    ${reprintTitle}
                    <div style="font-size: 9px; font-weight: 600; margin-top: 2px;">
                        ${rcptLang === 'km' ? 'បោះពុម្ពឡើងវិញនៅ៖' : 'Reprinted:'} ${new Date().toLocaleString()}
                    </div>
                </div>
            `;
        }
        if (isCancelled) {
            bannersHtml += `<div class="receipt-status-banner cancelled">*** ${rcptLang === 'km' ? 'បានបោះបង់' : (rcptLang === 'en' ? 'CANCELLED' : 'បានបោះបង់ / ORDER CANCELLED')} ***</div>`;
        } else if (isUnpaid) {
            bannersHtml += `<div class="receipt-status-banner">*** ${rcptLang === 'km' ? 'មិនទាន់ទូទាត់' : (rcptLang === 'en' ? 'UNPAID' : 'មិនទាន់ទូទាត់ / UNPAID')} ***</div>`;
        }

        // 4. Order Information
        const showInvoiceNo = isSettingOn(settings.receipt_show_invoice_no, true);
        const showDate = isSettingOn(settings.receipt_show_date, true);
        const showCashier = isSettingOn(settings.receipt_show_cashier, true);
        const showCustomer = isSettingOn(settings.receipt_show_customer, true);
        const showWasher = isSettingOn(settings.receipt_show_washer, false);

        let metaRowsHtml = '';
        if (showInvoiceNo || showDate) {
            metaRowsHtml += `
                <div class="receipt-meta-row">
                    ${showInvoiceNo ? `<span>${getLbl('invoice', 'វិក្កយបត្រ៖', 'Invoice #:', 'វិក្កយបត្រ / Invoice #:')} <strong>${this.escapeHtml(order.order_number || 'ORD-000')}</strong></span>` : '<span></span>'}
                    ${showDate ? `<span>${this.escapeHtml(order.created_at || order.paid_at || new Date().toLocaleString())}</span>` : ''}
                </div>
            `;
        }
        if (showCashier || showCustomer) {
            metaRowsHtml += `
                <div class="receipt-meta-row">
                    ${showCashier ? `<span>${getLbl('cashier', 'បេឡា៖', 'Cashier:', 'បេឡា / Cashier:')} ${this.escapeHtml(order.cashier_name || this.currentUser?.full_name || 'Cashier')}</span>` : '<span></span>'}
                    ${showCustomer ? `<span>${getLbl('customer', 'អតិថិជន៖', 'Customer:', 'អតិថិជន / Customer:')} ${this.formatCustomerName(order.customer_name || 'Walk-in Guest')}</span>` : ''}
                </div>
            `;
        }
        if (showWasher && (order.washers || order.washer_name)) {
            const catalog = (typeof PosStorage !== 'undefined' ? PosStorage.getCatalog() : {}) || {};
            const washers = catalog.washers || [];
            let wName = order.washer_name || '';
            if (!wName && Array.isArray(order.washers)) {
                wName = order.washers.map(id => washers.find(w => w.id == id)?.full_name || `#${id}`).join(', ');
            }
            if (wName) {
                metaRowsHtml += `
                    <div class="receipt-meta-row">
                        <span>${getLbl('washer', 'ជាងលាង៖', 'Washer:', 'ជាងលាង / Washer:')} ${this.escapeHtml(wName)}</span>
                    </div>
                `;
            }
        }
        const metaHtml = metaRowsHtml ? `<div class="receipt-meta-grid">${metaRowsHtml}</div>` : '';

        // License Plate Badge
        const showPlate = isSettingOn(settings.receipt_show_plate, true);
        const showVehicleType = isSettingOn(settings.receipt_show_vehicle_type, false);
        let plateHtml = '';
        if (showPlate) {
            const vtypeStr = (showVehicleType && order.vehicle_type) ? ` (${order.vehicle_type.replace(/_/g, ' ').toUpperCase()})` : '';
            plateHtml = `
                <div class="receipt-plate-badge">
                    <span class="receipt-plate-label">
                        <span>${getLbl('plate', 'ស្លាកលេខ៖', 'PLATE #:', 'PLATE #:')}</span>
                        ${vtypeStr ? `<span class="receipt-plate-sub">${this.escapeHtml(vtypeStr)}</span>` : ''}
                    </span>
                    <span class="receipt-plate-number">${this.escapeHtml(order.plate_number || 'WALK-IN')}</span>
                </div>
            `;
        }

        // 5. Items Table (3 columns: Item / Qty / Price)
        const items = order.items || [];
        const itemsHtml = items.map(it => {
            const lineTotal = ((it.price_usd || 0) * (it.qty || 1)).toFixed(2);
            const itemName = (rcptLang === 'km' && it.name_km) ? it.name_km : ((rcptLang === 'en' && it.name_en) ? it.name_en : (it.name || it.name_en || it.service_name || 'Item'));
            const qty = it.qty || 1;
            const unitPrice = qty > 1 ? ((it.price_usd || 0)).toFixed(2) : null;
            return `
                <tr>
                    <td class="col-item">
                        ${this.escapeHtml(itemName)}
                        ${unitPrice ? `<div style="font-size: 9px; font-weight: 600; font-family: monospace;">(${qty} x $${unitPrice})</div>` : ''}
                    </td>
                    <td class="col-qty">${qty}</td>
                    <td class="col-price">$${lineTotal}</td>
                </tr>
            `;
        }).join('');

        // Item count summary
        const showItemCount = isSettingOn(settings.receipt_show_item_count, false);
        const itemCountHtml = showItemCount ? `
            <div class="receipt-summary-row" style="font-size: 9.5px; margin: 3px 0;">
                <span>Total Items: ${items.length} (${items.reduce((s, it) => s + (it.qty || 1), 0)} Units)</span>
            </div>
        ` : '';

        // 6. Totals & Payment Calculations
        const subtotal = items.reduce((sum, it) => sum + ((it.price_usd || 0) * (it.qty || 1)), 0);
        const discountUsd = parseFloat(order.discount_usd || 0);
        const ptsRedeemed = parseInt(order.points_redeemed || 0);
        const ptsDiscountUsd = parseFloat(order.points_discount_usd || 0);
        const manualDiscountUsd = Math.max(0, discountUsd - ptsDiscountUsd);
        const showDiscount = isSettingOn(settings.receipt_show_discount, true);
        const totalUsd = parseFloat(order.total_usd !== undefined ? order.total_usd : (subtotal - discountUsd));
        const totalKhr = parseInt(order.total_khr || Math.round(totalUsd * rate));

        let discHtml = '';
        if (showDiscount && manualDiscountUsd > 0) {
            discHtml = `
                <div class="receipt-summary-row">
                    <span>${getLbl('discount', 'បញ្ចុះតម្លៃ៖', 'Discount:', 'បញ្ចុះតម្លៃ / Discount:')}</span>
                    <span style="font-family: monospace; font-weight: 700;">-$${manualDiscountUsd.toFixed(2)}</span>
                </div>
            `;
        }

        let ptsDiscHtml = '';
        if (ptsRedeemed > 0 && ptsDiscountUsd > 0) {
            ptsDiscHtml = `
                <div class="receipt-summary-row">
                    <span>${getLbl('pointsRedeemed', `ពិន្ទុ (${ptsRedeemed} pts)៖`, `Points (${ptsRedeemed} pts):`, `ពិន្ទុ / Points (${ptsRedeemed} pts):`)}</span>
                    <span style="font-family: monospace; font-weight: 700;">-$${ptsDiscountUsd.toFixed(2)}</span>
                </div>
            `;
        }

        const showTax = isSettingOn(settings.receipt_show_tax, false);
        let taxHtml = '';
        if (showTax) {
            const taxAmt = (subtotal - discountUsd) * 0.10;
            taxHtml = `
                <div class="receipt-summary-row">
                    <span>${getLbl('tax', 'ពន្ធ / Tax (10%):', 'Tax / VAT (10%):', 'ពន្ធ / Tax (10%):')}</span>
                    <span style="font-family: monospace; font-weight: 700;">$${taxAmt.toFixed(2)}</span>
                </div>
            `;
        }

        const showPayment = isSettingOn(settings.receipt_show_payment, true);
        let paymentBlockHtml = '';
        if (showPayment) {
            let methodStr = (order.payment_method || 'cash').toUpperCase();
            if (methodStr === 'CASH') methodStr = (rcptLang === 'en') ? 'CASH' : ((rcptLang === 'km') ? 'សាច់ប្រាក់' : 'សាច់ប្រាក់ (CASH)');
            else if (methodStr === 'ABA') methodStr = 'ABA PAY';
            else if (methodStr === 'KHQR') methodStr = 'KHQR SCAN';

            if (isUnpaid) {
                methodStr = (rcptLang === 'km') ? 'មិនទាន់ទូទាត់' : 'UNPAID';
            }

            let paymentDetailHtml = '';
            if (!isUnpaid && (order.payment_method || 'cash').toLowerCase() === 'cash') {
                const tendered = parseFloat(order.amount_tendered_usd || totalUsd);
                const change = parseFloat(order.change_usd || 0);
                const changeKhr = Math.round(change * rate);
                paymentDetailHtml = `
                    <div class="receipt-summary-row">
                        <span>${getLbl('tendered', 'ប្រាក់ទទួល៖', 'Tendered:', 'ប្រាក់ទទួល / Tendered:')}</span>
                        <span style="font-family: monospace; font-weight: 700;">$${tendered.toFixed(2)}</span>
                    </div>
                    <div class="receipt-summary-row" style="font-weight: 700;">
                        <span>${getLbl('change', 'ប្រាក់អាប់៖', 'Change:', 'ប្រាក់អាប់ / Change:')}</span>
                        <span style="font-family: monospace;">$${change.toFixed(2)}${rcptLang !== 'en' && changeKhr > 0 ? ` (${changeKhr.toLocaleString()} ៛)` : ''}</span>
                    </div>
                `;
            } else if (isUnpaid) {
                paymentDetailHtml = `
                    <div class="receipt-summary-row" style="font-weight: 800;">
                        <span>${rcptLang === 'km' ? 'ប្រាក់ត្រូវបង់៖' : 'Amount Due:'}</span>
                        <span style="font-family: monospace;">$${totalUsd.toFixed(2)} (${totalKhr.toLocaleString()} ៛)</span>
                    </div>
                `;
            }

            paymentBlockHtml = `
                <div class="receipt-payment-block">
                    <div class="receipt-summary-row" style="font-weight: 700;">
                        <span>${getLbl('payment', 'វិធីទូទាត់៖', 'Payment:', 'វិធីទូទាត់ / Payment:')}</span>
                        <span>${methodStr}</span>
                    </div>
                    ${paymentDetailHtml}
                </div>
            `;
        }

        // 7. Mileage & Next Oil Care Reminder
        const showOilReminder = isSettingOn(settings.receipt_show_oil_reminder, true);
        let oilCareHtml = '';
        if (showOilReminder) {
            const oilTitle = rcptLang === 'km' ? 'រំលឹកប្តូរប្រេង' : (rcptLang === 'en' ? 'OIL CARE REMINDER' : 'រំលឹកប្តូរប្រេង / OIL CARE REMINDER');
            let mileageLine = '';
            if (order.current_mileage && parseFloat(order.current_mileage) > 0) {
                const curKm = parseFloat(order.current_mileage);
                const nextMileageVal = order.next_oil_mileage || (curKm + (parseInt(settings.default_oil_mileage) || 5000));
                const nextDateVal = order.next_oil_date ? ` (Due: ${order.next_oil_date})` : '';
                mileageLine = `Current: ${curKm.toLocaleString()} km | Next: ${nextMileageVal.toLocaleString()} km${nextDateVal}`;
            } else {
                mileageLine = 'Current: ________ km | Next: ________ km';
            }
            oilCareHtml = `
                <div class="receipt-oil-reminder-box">
                    <div class="receipt-oil-reminder-title"><i class="fa-solid fa-oil-can"></i> ${oilTitle}</div>
                    <div>${mileageLine}</div>
                    ${rcptLang !== 'en' ? '<div style="font-size: 9px; margin-top: 2px;">សូមប្តូរប្រេងម៉ាស៊ីនពេលដល់កាលកំណត់ ឬគីឡូម៉ែត្រកំណត់</div>' : ''}
                </div>
            `;
        }

        // 8. Repair Notes Box
        const showNotes = isSettingOn(settings.receipt_show_notes, true);
        let repairNotesHtml = '';
        if (showNotes && order.repair_notes) {
            const noteTitle = rcptLang === 'km' ? 'ចំណាំត្រួតពិនិត្យ៖' : (rcptLang === 'en' ? 'INSPECTION NOTE:' : 'ចំណាំត្រួតពិនិត្យ / INSPECTION NOTE:');
            repairNotesHtml = `
                <div class="receipt-notes-box">
                    <div style="font-weight: 800; text-transform: uppercase; margin-bottom: 2px;">${noteTitle}</div>
                    <div>${this.escapeHtml(order.repair_notes)}</div>
                </div>
            `;
        }

        // Extra Footer Lines
        const footerExtraHtml = (settings.receipt_footer_extra && settings.receipt_footer_extra.trim()) ? `<div class="receipt-extra-lines">${this.escapeHtml(settings.receipt_footer_extra.trim()).replace(/\n/g, '<br>')}</div>` : '';

        // 9. Footer
        const showFooter = isSettingOn(settings.receipt_show_footer, true);
        const footerMsg = settings.receipt_footer || 'Thank you for your visit!';
        const bottomLine = settings.receipt_bottom_line || 'Powered by Counter POS';
        const footerHtml = showFooter ? `
            <div class="receipt-divider-dashed"></div>
            <div class="receipt-footer">
                <div class="receipt-footer-msg">${this.escapeHtml(footerMsg)}</div>
                <div class="receipt-footer-sub">${this.escapeHtml(bottomLine)}</div>
            </div>
        ` : '';

        // Dynamic classes
        const paperClass = (settings.receipt_paper_size === '58mm') ? ' paper-58mm' : '';
        const fontClass = ' font-' + (settings.receipt_font_size || 'normal');
        const boldClass = (settings.receipt_bold_mode === '0') ? ' bold-off' : '';
        const spacingClass = ' spacing-' + (settings.receipt_line_spacing || 'normal');
        const headerAlignClass = ' align-' + (settings.receipt_header_align || 'center');

        const showExchangeRate = isSettingOn(settings.receipt_show_exchange_rate, false) || order.exchange_rate || order.show_exchange_rate;

        // Assemble into the unified printable wrapper
        const printArea = document.getElementById('receiptPrintArea');
        if (printArea) {
            printArea.className = `unified-receipt receipt-paper${paperClass}${fontClass}${boldClass}${spacingClass}`;
            printArea.innerHTML = `
                <div class="receipt-header${headerAlignClass}">
                    ${logoHtml}
                    ${shopNameHtml}
                    ${shopAddressHtml}
                    ${shopPhoneHtml}
                    ${welcomeLineHtml}
                    ${headerExtraHtml}
                    <div class="receipt-divider-dashed"></div>
                </div>

                ${bannersHtml}
                ${metaHtml}
                ${plateHtml}

                <table class="receipt-items-table">
                    <thead>
                        <tr>
                            <th style="text-align: left;">${getLbl('item', 'ទំនិញ/សេវា', 'ITEM', 'ITEM / ទំនិញ')}</th>
                            <th style="text-align: center; width: 36px;">${getLbl('qty', 'ចំនួន', 'QTY', 'QTY')}</th>
                            <th style="text-align: right; width: 68px;">${getLbl('price', 'តម្លៃ', 'PRICE', 'PRICE')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${itemsHtml}
                    </tbody>
                </table>
                ${itemCountHtml}

                <div class="receipt-totals-block">
                    <div class="receipt-divider-dashed"></div>

                    <div class="receipt-summary-row">
                        <span>${getLbl('subtotal', 'សរុបបឋម៖', 'Subtotal:', 'សរុបបឋម / Subtotal:')}</span>
                        <span style="font-family: monospace; font-weight: 700;">$${subtotal.toFixed(2)}</span>
                    </div>
                    ${discHtml}
                    ${ptsDiscHtml}
                    ${taxHtml}

                    <div class="receipt-divider-dashed"></div>

                    <div class="receipt-total-usd-row">
                        <span>${getLbl('total_usd', 'សរុប USD៖', 'TOTAL USD:', 'សរុប USD / TOTAL USD:')}</span>
                        <span class="amount">$${totalUsd.toFixed(2)}</span>
                    </div>
                    <div class="receipt-total-khr-row">
                        <span>${getLbl('total_khr', 'សរុប រៀល៖', 'TOTAL KHR:', 'សរុប រៀល / TOTAL KHR:')}</span>
                        <span>${totalKhr.toLocaleString()} ៛</span>
                    </div>

                    ${showExchangeRate ? `
                    <div class="receipt-exchange-rate">
                        ${getLbl('rate', 'អត្រាប្តូរប្រាក់៖', 'Rate:', 'អត្រាប្តូរប្រាក់ / Rate:')} $1.00 = ${rate.toLocaleString()} ៛
                    </div>` : ''}

                    <div class="receipt-divider-solid"></div>
                    ${paymentBlockHtml}
                </div>

                ${oilCareHtml}
                ${repairNotesHtml}
                ${footerExtraHtml}
                ${footerHtml}
            `;
        }
    }

    static renderWorkshopTicket(order) {
        if (!order) {
            alert(I18nManager.t('noOrderToPrint') || 'No order selected');
            return;
        }

        this.isPrintingDailyReport = false;
        this.isPrintingWorkshopTicket = true;
        this.currentReceiptOrder = order;

        const currentLang = I18nManager.getLang();
        const catalog = PosStorage.getCatalog() || {};
        const washers = catalog.washers || [];
        const mechanics = catalog.mechanics || [];

        const washerNames = (order.washers || []).map(id => washers.find(w => w.id == id)?.full_name || `#${id}`).join(', ');
        const mechanicNames = (order.mechanics || []).map(id => mechanics.find(m => m.id == id)?.full_name || `#${id}`).join(', ');

        const modalTitle = document.querySelector('#modalReceipt h3');
        if (modalTitle) modalTitle.textContent = I18nManager.t('washerTicket') || 'Washer Ticket';
        const btnWasher = document.getElementById('btnPrintWasherReceipt');
        if (btnWasher) btnWasher.style.display = 'none';

        const vtypeStr = PosThermalPrinter.formatVehicleType ? PosThermalPrinter.formatVehicleType(order.vehicle_type) : order.vehicle_type;

        const items = order.items || [];
        const itemsHtml = items.map((it, idx) => {
            const name = (currentLang === 'km' && it.name_km) ? it.name_km : (it.name || it.name_en || 'Service');
            return `
                <tr>
                    <td class="text-left" style="font-weight: 700; word-break: break-word; padding: 3px 0;">
                        ${idx + 1}. ${this.escapeHtml(name)}
                    </td>
                    <td class="text-right" style="width: 45px; font-weight: bold; white-space: nowrap;">
                        x${it.qty || 1}
                    </td>
                </tr>
            `;
        }).join('');

        const printArea = document.getElementById('receiptPrintArea');
        if (printArea) {
            printArea.innerHTML = `
                <div class="receipt-header">
                    <div style="font-size: 15px; font-weight: 800; text-transform: uppercase;">
                        ${I18nManager.t('workshopTicketTitle')}
                    </div>
                    <div style="font-size: 13px; font-weight: bold; margin-top: 2px;">
                        #${this.escapeHtml(order.order_number || '')}
                    </div>
                    <div style="font-size: 10px; margin-top: 2px;">
                        ${this.escapeHtml(order.created_at || new Date().toLocaleString())}
                    </div>
                </div>

                <!-- Giant License Plate -->
                <div style="background: #000000; color: #ffffff; padding: 8px 4px; text-align: center; border-radius: 4px; margin: 6px 0;">
                    <div style="font-size: 10px; letter-spacing: 1px; text-transform: uppercase;">
                        ${I18nManager.t('plateNoLabel')}
                    </div>
                    <div style="font-size: 26px; font-weight: 900; letter-spacing: 1.5px; line-height: 1.2;">
                        ${this.escapeHtml(order.plate_number || 'WALK-IN')}
                    </div>
                </div>

                <div style="font-size: 11px; line-height: 1.45; margin-top: 6px;">
                    <div style="display: flex; justify-content: space-between;">
                        <span>${I18nManager.t('vehicleType') || 'Vehicle'}:</span>
                        <strong>${this.escapeHtml(vtypeStr)}</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between;">
                        <span>${I18nManager.t('customerLabel')}</span>
                        <span>${this.formatCustomerName(order.customer_name || 'Walk-in')}</span>
                    </div>
                    ${washerNames ? `
                    <div style="margin-top: 3px;">
                        <strong>${I18nManager.t('assignedWashers')}</strong> ${this.escapeHtml(washerNames)}
                    </div>` : ''}
                    ${mechanicNames ? `
                    <div style="margin-top: 2px;">
                        <strong>${I18nManager.t('assignedMechanics')}</strong> ${this.escapeHtml(mechanicNames)}
                    </div>` : ''}
                </div>

                <div class="receipt-divider"></div>

                <div style="font-weight: 800; font-size: 11.5px; margin-bottom: 4px;">
                    ${I18nManager.t('servicesRequired')}
                </div>
                <table class="receipt-table">
                    <tbody>
                        ${itemsHtml}
                    </tbody>
                </table>

                ${order.repair_notes ? `
                <div style="border: 1.5px solid #000; padding: 5px; margin-top: 6px; font-size: 10.5px;">
                    <strong>${I18nManager.t('repairNotes')}:</strong>
                    <div style="margin-top: 2px; word-break: break-word;">${this.escapeHtml(order.repair_notes)}</div>
                </div>` : ''}

                ${order.current_mileage ? `
                <div style="font-size: 10.5px; margin-top: 4px;">
                    <strong>${I18nManager.t('mileage')}:</strong> ${order.current_mileage.toLocaleString()} km
                </div>` : ''}

                <div class="receipt-divider" style="margin-top: 10px;"></div>
                <div class="text-center" style="font-size: 9.5px; color: #555;">
                    -- ${I18nManager.t('workshopTicketTitle')} --
                </div>
            `;
        }
    }

    static renderDailyCloseZReport(report) {
        if (!report) return;

        this.isPrintingDailyReport = true;
        this.isPrintingWorkshopTicket = false;

        const modalTitle = document.querySelector('#modalReceipt h3');
        if (modalTitle) modalTitle.textContent = I18nManager.t('printCloseReport') || 'Z-Report';
        const btnWasher = document.getElementById('btnPrintWasherReceipt');
        if (btnWasher) btnWasher.style.display = 'none';

        const rate = this.getExchangeRate();
        const isOffline = !!report.is_offline;
        const settings = this.getSettings();
        const currentLang = I18nManager.getLang();

        // 1. Logo
        const showLogo = (settings.receipt_show_logo !== 0 && settings.receipt_show_logo !== '0' && settings.receipt_show_logo !== false);
        const logoSrc = PosStorage.getLogoDataUri() || this.resolveAssetUrl(settings.shop_logo_url || settings.shop_logo);
        const logoHtml = (showLogo && logoSrc) ? `
            <div style="text-align: center; margin-bottom: 6px;">
                <img src="${logoSrc}" alt="Shop Logo" class="receipt-logo"
                    style="max-height: 44px; max-width: 130px; object-fit: contain; margin: 0 auto; display: block; filter: grayscale(100%) contrast(140%); -webkit-filter: grayscale(100%) contrast(140%);">
            </div>
        ` : '';

        // 2. Shop Name
        const shopName = currentLang === 'km' ? (settings.shop_name_km || 'សេវាកម្មលាងរថយន្ត និងម៉ូតូទំនើប') : (settings.shop_name_en || 'Car Wash & Detailing');
        const shopAddressHtml = settings.shop_address ? `<div style="font-size: 10px; margin-top: 2px;">${this.escapeHtml(settings.shop_address)}</div>` : '';
        const shopPhoneHtml = settings.shop_phone ? `<div style="font-size: 10px;">Tel: ${this.escapeHtml(settings.shop_phone)}</div>` : '';

        // Device name
        const devSelect = document.getElementById('closeDeviceFilter');
        let deviceName = (devSelect && devSelect.selectedIndex > 0) ? devSelect.options[devSelect.selectedIndex].text : (report.device_name || report.pos_device_name || 'Terminal 1');

        const cashierName = this.currentUser?.full_name || 'Cashier';

        // Order Counts
        const paidCount = parseInt(report.paid_orders !== undefined ? report.paid_orders : (report.paid_orders_count || 0));
        const unpaidCount = parseInt(report.unpaid_orders !== undefined ? report.unpaid_orders : (report.unpaid_orders_count || 0));
        const cancelledCount = parseInt(report.cancelled_orders !== undefined ? report.cancelled_orders : (report.cancelled_orders_count || 0));

        // Sales totals
        const netSalesUsd = parseFloat(report.total_sales_usd || 0);
        const discountUsd = parseFloat(report.discount_total_usd || 0);
        const grossSalesUsd = netSalesUsd + discountUsd;

        const cashSales = parseFloat(report.cash_sales_usd || 0);
        const abaSales = parseFloat(report.aba_sales_usd || 0);
        const khqrSales = parseFloat(report.khqr_sales_usd || 0);

        const unpaidUsd = parseFloat(report.unpaid_sales_usd || 0);
        const cancelledUsd = parseFloat(report.cancelled_sales_usd || 0);
        const expensesUsd = parseFloat(report.expenses_usd || 0);
        const openingCashUsd = parseFloat(report.opening_cash_usd || 0);
        const expectedCash = parseFloat(report.expected_cash_usd !== undefined ? report.expected_cash_usd : Math.max(0, cashSales - expensesUsd));

        const countUsd = parseFloat(document.getElementById('drawerCountUsd')?.value || 0);
        const countKhr = parseFloat(document.getElementById('drawerCountKhr')?.value || 0);
        const actualTotalUsd = countUsd + (countKhr / rate);
        const diffUsd = actualTotalUsd - expectedCash;

        const printArea = document.getElementById('receiptPrintArea');
        if (printArea) {
            printArea.innerHTML = `
                <div class="receipt-header">
                    ${logoHtml}
                    <div class="receipt-shop-name">${this.escapeHtml(shopName)}</div>
                    ${shopAddressHtml}
                    ${shopPhoneHtml}
                    <div class="receipt-badge-banner ${isOffline ? 'unpaid' : ''}" style="margin-top: 8px;">
                        ${isOffline ? I18nManager.t('offlineNotFinal') : I18nManager.t('zReportTitle')}
                    </div>
                    <div style="font-size: 10px; margin-top: 3px;">
                        ${I18nManager.t('dateTimeLabel')} ${new Date().toLocaleString()}
                    </div>
                </div>

                <div style="font-size: 11px; line-height: 1.45;">
                    <div style="display: flex; justify-content: space-between;">
                        <span>${I18nManager.t('reportDateLabel')}</span>
                        <strong>${this.escapeHtml(report.report_date || new Date().toISOString().slice(0, 10))}</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between;">
                        <span>${I18nManager.t('deviceLabel')}</span>
                        <strong>${this.escapeHtml(deviceName)}</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between;">
                        <span>${I18nManager.t('cashierLabel')}</span>
                        <strong>${this.escapeHtml(cashierName)}</strong>
                    </div>
                </div>

                <div class="receipt-divider"></div>

                <!-- Order counts: Paid, Unpaid, Cancelled -->
                <div style="font-size: 11px; line-height: 1.45;">
                    <div style="display: flex; justify-content: space-between;">
                        <span>${I18nManager.t('paidOrdersCountLabel')}</span>
                        <strong>${paidCount}</strong>
                    </div>
                    <div style="display: flex; justify-content: space-between; color: #555;">
                        <span>${I18nManager.t('unpaidOrdersLabel')}</span>
                        <span>${unpaidCount}</span>
                    </div>
                    <div style="display: flex; justify-content: space-between; color: #555;">
                        <span>${I18nManager.t('cancelledOrdersLabel')}</span>
                        <span>${cancelledCount}</span>
                    </div>
                </div>

                <div class="receipt-divider"></div>

                <!-- Sales Summary (Gross, Discounts, Net) in USD and KHR -->
                <div style="font-weight: 800; font-size: 11.5px; margin-bottom: 3px;">
                    ${I18nManager.t('salesSummary') || 'SALES SUMMARY'}
                </div>
                <table class="receipt-table">
                    <tbody>
                        <tr>
                            <td class="text-left">${I18nManager.t('grossSales')}</td>
                            <td class="text-right" style="font-family: monospace;">$${grossSalesUsd.toFixed(2)}</td>
                        </tr>
                        <tr>
                            <td class="text-left">${I18nManager.t('discountsGiven')}</td>
                            <td class="text-right" style="font-family: monospace;">-$${discountUsd.toFixed(2)}</td>
                        </tr>
                        <tr style="border-top: 1px solid #000; font-weight: bold; font-size: 12px;">
                            <td class="text-left">${I18nManager.t('netSales')}</td>
                            <td class="text-right" style="font-family: monospace;">$${netSalesUsd.toFixed(2)}</td>
                        </tr>
                        <tr style="font-weight: bold;">
                            <td class="text-left">${I18nManager.t('totalKhrLabel')}</td>
                            <td class="text-right" style="font-family: monospace;">${Math.round(netSalesUsd * rate).toLocaleString()} ៛</td>
                        </tr>
                    </tbody>
                </table>

                <div class="receipt-divider"></div>

                <!-- Payments by method (Cash, ABA, KHQR) in USD and KHR -->
                <div style="font-weight: 800; font-size: 11.5px; margin-bottom: 3px;">
                    ${I18nManager.t('paymentsByMethod')}
                </div>
                <table class="receipt-table">
                    <tbody>
                        <tr>
                            <td class="text-left">${I18nManager.t('cashSalesLabel')}</td>
                            <td class="text-right" style="font-family: monospace;">$${cashSales.toFixed(2)} (${Math.round(cashSales * rate).toLocaleString()} ៛)</td>
                        </tr>
                        <tr>
                            <td class="text-left">${I18nManager.t('abaSalesLabel')}</td>
                            <td class="text-right" style="font-family: monospace;">$${abaSales.toFixed(2)} (${Math.round(abaSales * rate).toLocaleString()} ៛)</td>
                        </tr>
                        <tr>
                            <td class="text-left">${I18nManager.t('khqrSalesLabel')}</td>
                            <td class="text-right" style="font-family: monospace;">$${khqrSales.toFixed(2)} (${Math.round(khqrSales * rate).toLocaleString()} ៛)</td>
                        </tr>
                    </tbody>
                </table>

                <div class="receipt-divider"></div>

                <!-- Non-Sales (Unpaid & Cancelled) -->
                <table class="receipt-table" style="color: #444; font-size: 10.5px;">
                    <tbody>
                        <tr>
                            <td class="text-left">${I18nManager.t('unpaidTotalLabel')} (${unpaidCount})</td>
                            <td class="text-right" style="font-family: monospace;">$${unpaidUsd.toFixed(2)} (${Math.round(unpaidUsd * rate).toLocaleString()} ៛)</td>
                        </tr>
                        <tr>
                            <td class="text-left">${I18nManager.t('cancelledOrdersLabel')} (${cancelledCount})</td>
                            <td class="text-right" style="font-family: monospace;">$${cancelledUsd.toFixed(2)}</td>
                        </tr>
                    </tbody>
                </table>

                <div class="receipt-divider"></div>

                <!-- Cash Drawer Audit -->
                <div style="font-weight: 800; font-size: 11.5px; margin-bottom: 3px;">
                    ${I18nManager.t('cashDrawerTitle') || 'CASH DRAWER AUDIT'}
                </div>
                <table class="receipt-table">
                    <tbody>
                        ${openingCashUsd > 0 ? `
                        <tr>
                            <td class="text-left">${I18nManager.t('openingCashLabel')}</td>
                            <td class="text-right" style="font-family: monospace;">$${openingCashUsd.toFixed(2)}</td>
                        </tr>` : ''}
                        <tr>
                            <td class="text-left">${I18nManager.t('cashSalesLabel')}</td>
                            <td class="text-right" style="font-family: monospace;">$${cashSales.toFixed(2)}</td>
                        </tr>
                        ${expensesUsd > 0 ? `
                        <tr>
                            <td class="text-left">${I18nManager.t('expensesDeductedLabel')}</td>
                            <td class="text-right" style="font-family: monospace;">-$${expensesUsd.toFixed(2)}</td>
                        </tr>` : ''}
                        <tr style="border-top: 1px dashed #000; font-weight: bold;">
                            <td class="text-left">${I18nManager.t('expectedCashLabel')}</td>
                            <td class="text-right" style="font-family: monospace;">$${expectedCash.toFixed(2)} (${Math.round(expectedCash * rate).toLocaleString()} ៛)</td>
                        </tr>
                        <tr style="font-weight: bold;">
                            <td class="text-left">${I18nManager.t('countedCashLabel')}</td>
                            <td class="text-right" style="font-family: monospace;">$${actualTotalUsd.toFixed(2)} (${Math.round(actualTotalUsd * rate).toLocaleString()} ៛)</td>
                        </tr>
                        <tr style="border-top: 1px solid #000; font-weight: 800; font-size: 12px;">
                            <td class="text-left">${I18nManager.t('varianceLabel')}</td>
                            <td class="text-right" style="font-family: monospace;">${diffUsd >= 0 ? '+' : ''}$${diffUsd.toFixed(2)} (${diffUsd >= 0 ? '+' : ''}${Math.round(diffUsd * rate).toLocaleString()} ៛)</td>
                        </tr>
                    </tbody>
                </table>

                <div class="receipt-divider"></div>

                <!-- Signatures -->
                <div style="margin-top: 20px; font-size: 10.5px;">
                    <div style="display: flex; justify-content: space-between; gap: 16px;">
                        <div style="flex: 1; text-align: center;">
                            <div class="receipt-signature-line"></div>
                            <div>${I18nManager.t('cashierSignature')}</div>
                        </div>
                        <div style="flex: 1; text-align: center;">
                            <div class="receipt-signature-line"></div>
                            <div>${I18nManager.t('managerSignature')}</div>
                        </div>
                    </div>
                </div>

                <div class="receipt-divider" style="margin-top: 14px;"></div>
                <div class="text-center" style="font-size: 9px; color: #555;">
                    ${isOffline ? I18nManager.t('offlineNotFinal') : `${this.escapeHtml(I18nManager.t('appSubtitle'))} • End of Report`}
                </div>
            `;
        }
    }

    // ========================================================
    // BAYS & QUEUE MANAGEMENT (Requirements 1, 2, 3, 4, 5)
    // ========================================================
    static currentBaysData = null;
    static isBaysPolling = false;
    static finishingBayOrders = new Set();

    static async fetchBaysAndQueue(isAutoPoll = false) {
        if (!this.isOnline) {
            this.handleBaysOffline();
            return null;
        }

        try {
            const res = await PosApi.getBaysAndQueue();
            if (res && res.success) {
                this.currentBaysData = res;
                this.handleBaysOnline();

                const totalWaiting = res.total_waiting ?? (res.wash_queue?.length || 0);
                const qBadge = document.getElementById('queueTotalWaitingBadge');
                if (qBadge) qBadge.textContent = totalWaiting;
                const wBadge = document.getElementById('washerWaitingBadge');
                if (wBadge) wBadge.textContent = res.wash_queue?.length || 0;

                this.renderCashierBays(res.bays, res.wash_queue, res.technical_queue);
                this.renderWasherBays(res.bays, res.wash_queue);
                this.renderBayStatusStrip(res.bays, res.wash_queue, res.technical_queue);

                return res;
            } else {
                throw new Error(res?.message || 'Failed to load bays');
            }
        } catch (e) {
            console.warn('Bays fetch error:', e);
            if (e.isOffline || !navigator.onLine || !this.isOnline || e.message === 'NETWORK_OFFLINE') {
                this.handleBaysOffline();
            } else if (!isAutoPoll) {
                this.showAppAlert(e.message || 'Failed to fetch bays from back office');
            }
            return null;
        }
    }

    static async pollBaysAndQueue() {
        if (!this.isOnline || this.isBaysPolling) return;
        this.isBaysPolling = true;
        try {
            await this.fetchBaysAndQueue(true);
        } finally {
            this.isBaysPolling = false;
        }
    }

    static handleBaysOffline() {
        const offlineBanner = document.getElementById('queueOfflineBanner');
        if (offlineBanner) offlineBanner.style.display = 'flex';
        const washerBanner = document.getElementById('washerOfflineBanner');
        if (washerBanner) washerBanner.style.display = 'flex';

        const qSync = document.getElementById('queueSyncIndicator');
        if (qSync) {
            qSync.style.background = '#fef2f2';
            qSync.style.color = '#dc2626';
            qSync.style.borderColor = '#fca5a5';
            qSync.innerHTML = `<i class="fa-solid fa-circle" style="font-size: 0.55rem; color: #dc2626;"></i> <span>Offline</span>`;
        }
        const wSync = document.getElementById('washerSyncIndicator');
        if (wSync) {
            wSync.style.background = '#fef2f2';
            wSync.style.color = '#dc2626';
            wSync.style.borderColor = '#fca5a5';
            wSync.innerHTML = `<i class="fa-solid fa-circle" style="font-size: 0.55rem; color: #dc2626;"></i> <span>Offline</span>`;
        }

        document.querySelectorAll('.btn-assign-next, .btn-washer-assign, [data-action="assign-bay-modal"]').forEach(btn => {
            btn.disabled = true;
            btn.setAttribute('title', I18nManager.t('offlineAssignDisabled') || 'Offline: cannot assign bay');
        });
    }

    static handleBaysOnline() {
        const offlineBanner = document.getElementById('queueOfflineBanner');
        if (offlineBanner) offlineBanner.style.display = 'none';
        const washerBanner = document.getElementById('washerOfflineBanner');
        if (washerBanner) washerBanner.style.display = 'none';

        const qSync = document.getElementById('queueSyncIndicator');
        if (qSync) {
            qSync.style.background = '#f0fdf4';
            qSync.style.color = '#166534';
            qSync.style.borderColor = '#bbf7d0';
            qSync.innerHTML = `<i class="fa-solid fa-circle live-pulse-dot"></i> <span>Live</span>`;
        }
        const wSync = document.getElementById('washerSyncIndicator');
        if (wSync) {
            wSync.style.background = '#f0fdf4';
            wSync.style.color = '#166534';
            wSync.style.borderColor = '#bbf7d0';
            wSync.innerHTML = `<i class="fa-solid fa-circle live-pulse-dot"></i> <span>Live</span>`;
        }

        document.querySelectorAll('.btn-assign-next, .btn-washer-assign, [data-action="assign-bay-modal"]').forEach(btn => {
            btn.disabled = false;
            btn.removeAttribute('title');
        });
    }

    static renderCashierBays(bays, washQueue = [], techQueue = []) {
        const container = document.getElementById('cashierBaysGrid');
        if (!container) return;
        const allQueue = [...(washQueue || []), ...(techQueue || [])];

        if (!Array.isArray(bays) || bays.length === 0) {
            container.innerHTML = `<div style="grid-column: 1/-1; text-align: center; padding: 1.5rem; color: var(--text-muted);">${I18nManager.t('noBaysFound') || 'No bays found'}</div>`;
            return;
        }

        const freeCount = bays.filter(b => b.status === 'free').length;
        const busyCount = bays.filter(b => b.status !== 'free').length;
        const summaryEl = document.getElementById('baysCapacitySummary');
        if (summaryEl) {
            summaryEl.innerHTML = `<i class="fa-solid fa-circle-check text-success"></i> <span><strong>${freeCount}</strong> Free &bull; <strong>${busyCount}</strong> In Service</span>`;
        }

        let html = '';
        bays.forEach(bay => {
            const isFree = (bay.status === 'free');
            const skill = bay.skill_tag || '';
            const isOil = (bay.bay_type === 'oil' || bay.bay_type === 'oil_change' || skill === 'oil_only');
            const isWash = (bay.bay_type === 'wash' || skill === 'wash_only' || (!isOil && skill !== 'wash_and_oil' && skill !== 'all'));
            const isHybrid = (skill === 'wash_and_oil' || skill === 'all');
            const typeLabel = isOil ? 'Oil / Tech' : (isHybrid ? 'Wash & Oil' : 'Wash Bay');
            const typeClass = isWash ? 'wash' : 'oil_change';
            const typeIcon = isWash ? 'fa-shower' : 'fa-wrench';
            const statusLabel = isFree ? (I18nManager.t('free') || 'FREE') : (I18nManager.t('busy') || 'BUSY');
            const bayNum = bay.bay_number || bay.id;

            const relevantQueue = isOil ? techQueue : (isWash ? washQueue : (allQueue || []));
            const nextCar = relevantQueue && relevantQueue.length > 0
                ? (relevantQueue.find(q => (!q.bay_id || q.bay_id == 0) && (q.status === 'waiting' || !q.status || q.status === 'pending')) || null)
                : null;

            let cardContentHtml = '';
            if (isFree) {
                if (nextCar) {
                    const assignTitle = I18nManager.t('assignNextCar') || 'Assign Next';
                    cardContentHtml = `
                        <div class="bay-empty-state" style="border: 1px solid #e2e8f0; background: #f8fafc;">
                            <div style="display: flex; align-items: center; justify-content: space-between; width: 100%;">
                                <span style="font-weight: 700; color: #334155; font-size: 0.82rem;"><i class="fa-solid fa-circle-check" style="color: #16a34a;"></i> ${I18nManager.t('free') || 'Clean & Ready'}</span>
                                <span style="font-size: 0.78rem; color: #64748b;">${I18nManager.t('nextInLine') || 'Next'}: <strong style="color: #0f172a;">${this.escapeHtml(nextCar.plate_number)}</strong></span>
                            </div>
                        </div>
                        <div class="bay-drop-zone-hint">
                            <i class="fa-solid fa-arrow-down-to-bracket"></i>
                            <span>${I18nManager.t('dropCarHere') || 'Drop car here to assign'}</span>
                        </div>
                        <button type="button" class="btn-assign-next" ${!this.isOnline ? 'disabled title="Offline"' : ''} onclick="PosApp.handleAssignBayOneTap(${bay.id}, ${nextCar.order_id}, '${this.escapeHtml(nextCar.plate_number)}', '${this.escapeHtml(bay.bay_name)}', event.currentTarget)">
                            <i class="fa-solid fa-play"></i> <span>${assignTitle}: <strong>${this.escapeHtml(nextCar.plate_number)}</strong></span>
                        </button>
                    `;
                } else {
                    cardContentHtml = `
                        <div class="bay-empty-state">
                            <div class="bay-empty-circle">
                                <i class="fa-solid fa-check"></i>
                            </div>
                            <span class="bay-empty-title">${I18nManager.t('free') || 'Clean & Ready'}</span>
                            <span class="bay-empty-sub">${I18nManager.t('noCarsWaiting') || 'Ready for vehicle'}</span>
                        </div>
                        <div class="bay-drop-zone-hint">
                            <i class="fa-solid fa-arrow-down-to-bracket"></i>
                            <span>${I18nManager.t('dropCarHere') || 'Drop car here to assign'}</span>
                        </div>
                    `;
                }
            } else {
                const plate = bay.plate_number || '--';
                const currentCar = bay.current_car || {};
                const orderId = Number(bay.current_order_id || currentCar.order_id || 0);
                const orderNumber = bay.order_number || currentCar.order_number || (orderId ? `ORD-${orderId}` : '');
                const custName = currentCar.customer_name || bay.customer_name || 'Registered Customer';
                const service = bay.service_names ? this.stripHtml(bay.service_names) : 'Car Wash';
                const duration = bay.in_bay_minutes ?? 0;
                const washStep = Number(currentCar.wash_step ?? bay.wash_step ?? 0);
                const washStages = ['Pre-rinse', 'Foam', 'Scrub', 'Dry & Shine', 'QC'];
                const nextWashLabel = washStep >= 5 ? 'Handover to Tech' : `Complete ${washStages[washStep] || 'Pre-rinse'}`;
                const supervisorWashAction = washStep >= 5 ? 'handover' : 'advance';
                cardContentHtml = `
                    <div class="bay-occupied-info">
                        <div class="bay-plate-timer-row">
                            <span class="bay-plate-badge">
                                <i class="fa-solid fa-car"></i> ${this.escapeHtml(plate)}
                            </span>
                            <span class="bay-timer-pill">
                                <i class="fa-regular fa-clock"></i> ${duration}m in bay
                            </span>
                        </div>
                        <div class="bay-service-text" title="${this.escapeHtml(service)}">
                            <i class="fa-solid fa-spray-can-sparkles text-primary"></i> <span>${this.escapeHtml(service)}</span>
                        </div>
                        <div class="bay-meta-row">
                            <span><i class="fa-regular fa-user"></i> ${this.escapeHtml(custName)}</span>
                            <span class="bay-ord-badge">${this.escapeHtml(orderNumber)}</span>
                        </div>
                        ${isOil ? '<div class="bay-drop-zone-hint">Technician completes this service from the Mechanic Workstation.</div>' : `
                        <button type="button" class="btn-complete-green cashier-bay-complete" ${!this.isOnline ? 'disabled title="Offline"' : ''}
                            onclick="PosApp.handleSupervisorWasherAction('${supervisorWashAction}', ${bay.id}, ${orderId}, 'advance', event.currentTarget)">
                            <i class="fa-solid ${washStep >= 5 ? 'fa-share' : 'fa-circle-check'}"></i> ${nextWashLabel} (Manager PIN)
                        </button>`}
                    </div>
                `;
            }

            html += `
                <div class="bay-card ${isFree ? 'bay-free bay-drop-target' : 'bay-busy'}" id="cashierBayCard-${bay.id}" data-bay-id="${bay.id}" data-bay-name="${this.escapeHtml(bay.bay_name)}" data-is-free="${isFree ? '1' : '0'}">
                    <div class="bay-card-top">
                        <div class="bay-name-title">
                            <div class="bay-tile-number ${isFree ? 'tile-free' : 'tile-busy'}">
                                ${bayNum}
                            </div>
                            <div class="bay-title-wrap">
                                <div class="bay-title-text">${this.escapeHtml(bay.bay_name)}</div>
                                <span class="bay-type-chip ${typeClass}"><i class="fa-solid ${typeIcon}"></i> ${typeLabel}</span>
                            </div>
                        </div>
                        <span class="bay-status-badge ${isFree ? 'free' : 'busy'}">
                            <i class="fa-solid ${isFree ? 'fa-circle-check' : 'fa-circle live-pulse-dot'}"></i>
                            ${statusLabel}
                        </span>
                    </div>
                    ${cardContentHtml}
                </div>
            `;
        });

        container.innerHTML = html;
        this.setupQueueDragAndDrop();
    }

    static renderWasherBays(bays, washQueue = []) {
        const container = document.getElementById('washerBaysGrid');
        if (!container) return;

        // Requirement 3: Washer screen shows the 3 bays (wash bays)
        const washBays = (bays || []).filter(b => b.bay_type === 'wash');
        const displayBays = washBays.length > 0 ? washBays : bays;
        const nextCar = washQueue && washQueue.length > 0 ? washQueue[0] : null;

        // Update Header Counts & Status
        const inWashCount = displayBays.filter(b => b.status !== 'free').length;
        const availCount = displayBays.filter(b => b.status === 'free').length;
        const isKm = (I18nManager.getLang() === 'km');
        const statusCountsEl = document.getElementById('washerStatusCounts');
        if (statusCountsEl) {
            statusCountsEl.textContent = isKm ? `${inWashCount} កំពុងលាង • ${availCount} ទំនេរ` : `${inWashCount} in wash • ${availCount} available`;
        }

        const countBadge = document.getElementById('washerBaysCountBadge');
        if (countBadge) {
            countBadge.textContent = displayBays.length;
        }

        const readyHint = document.getElementById('washerReadyBayHint');
        const readyText = document.getElementById('washerReadyBayText');
        const freeBay = displayBays.find(b => b.status === 'free');
        if (readyHint && readyText) {
            if (freeBay && nextCar) {
                const rawName = freeBay.bay_name || String(freeBay.id);
                const bName = rawName.toLowerCase().startsWith('bay') ? rawName : `Bay ${rawName}`;
                readyText.textContent = isKm ? `${bName} រួចរាល់សម្រាប់ដាក់រថយន្តចូល` : `${bName} ready to pull in`;
                readyHint.style.display = 'inline-flex';
            } else {
                readyHint.style.display = 'none';
            }
        }

        const stagesList = ['Pre-rinse', 'Foam', 'Scrub', 'Dry & Shine', 'QC'];

        let html = '';
        displayBays.forEach(bay => {
            const isFree = (bay.status === 'free');
            const duration = bay.in_bay_minutes ?? 0;
            const plate = bay.plate_number || '--';
            const serviceNames = bay.service_names || bay.current_car?.service_names;
            const service = serviceNames ? this.stripHtml(serviceNames) : 'Car Wash Service';
            const customerName = bay.current_car?.customer_name || bay.customer_name || 'Registered Customer';
            const vehicleCar = bay.vehicle_type ? (bay.vehicle_type.toUpperCase() + ' • ' + customerName) : customerName;
            const nextServiceName = bay.current_car?.next_service_name;
            const targetMins = Math.max(1, Number(bay.current_car?.target_duration_minutes || 25));

            const washStep = Math.max(0, Math.min(5, Number(bay.current_car?.wash_step || 0)));
            const hasNextTech = !!nextServiceName;
            const isHandoverReady = !isFree && washStep >= 5 && hasNextTech;
            const borderClass = isHandoverReady ? 'border-finished' : isFree ? 'border-free' : 'border-service';
            const tileClass = isHandoverReady ? 'tile-finished' : isFree ? 'tile-free' : 'tile-service';
            const chipClass = isHandoverReady ? 'chip-finished' : isFree ? 'chip-free' : 'chip-service';
            const chipIcon = isHandoverReady ? 'fa-wrench' : isFree ? 'fa-circle-check' : 'fa-droplet';
            const chipLabel = isHandoverReady ? 'Ready for Tech' : isFree ? (I18nManager.t('free') || 'Available') : (I18nManager.t('inService') || 'In Service');

            // Middle Section
            let bodyHtml = '';
            let stageHtml = '';
            let actionHtml = '';

            if (isFree) {
                bodyHtml = `
                    <div class="bay-free-body">
                        <div class="free-check-circle"><i class="fa-solid fa-check"></i></div>
                        <div class="free-info-wrap">
                            <div class="free-title">${I18nManager.t('bayCleanReady') || 'Bay is clean &amp; ready for vehicle'}</div>
                            <div class="free-subtitle">
                                ${nextCar ? `${I18nManager.t('nextInLine') || 'Next'}: <span class="mono-plate-preview"><i class="fa-solid fa-car"></i> ${this.escapeHtml(nextCar.plate_number)}</span> &middot; ${this.escapeHtml(nextCar.vehicle_type || 'Vehicle')}` : (I18nManager.t('noCarsWaiting') || 'No vehicles waiting in queue')}
                            </div>
                        </div>
                    </div>
                `;

                const btnText = nextCar ? `${I18nManager.t('assignNextCar') || 'Put Next Car'}: ${this.escapeHtml(nextCar.plate_number)}` : (I18nManager.t('waitingForVehicles') || 'Waiting for vehicles');
                actionHtml = `
                    <div class="bay-actions-row">
                        <button type="button" class="btn-pullin-action ${nextCar ? 'btn-pullin-ready' : 'btn-pullin-empty'}" ${!nextCar || !this.isOnline ? 'disabled' : ''} onclick="PosApp.handleWasherAssignBay(${bay.id}, ${nextCar ? nextCar.order_id : 0}, '${nextCar ? this.escapeHtml(nextCar.plate_number) : ''}', '${this.escapeHtml(bay.bay_name)}', event.currentTarget)">
                            <i class="fa-solid ${nextCar ? 'fa-play' : 'fa-clock'} mr-1"></i> ${btnText}
                        </button>
                    </div>
                `;
            } else {
                let rightMeta = '';
                if (washStep >= 5) {
                    rightMeta = `
                        <div class="timer-box">
                            <div class="done-badge"><i class="fa-solid fa-flag-checkered"></i> Done</div>
                            <div class="timer-sub">${isKm ? 'ត្រៀមប្រគល់ជូនជាង' : 'Handover ready'}</div>
                        </div>
                    `;
                } else {
                    rightMeta = `
                        <div class="timer-box">
                            <div class="timer-clock mono"><i class="fa-regular fa-clock mr-1"></i>${duration}m</div>
                            <div class="timer-sub">${isKm ? `នៃគោលដៅ ${targetMins} នាទី` : `of ${targetMins} min target`}</div>
                        </div>
                    `;
                }

                bodyHtml = `
                    <div class="bay-occupied-body">
                        <div class="plate-meta-group">
                            <div class="plate-badge-dark mono"><i class="fa-solid fa-car mr-1"></i>${this.escapeHtml(plate)}</div>
                            <div class="vehicle-info">
                                <div class="vehicle-car">${this.escapeHtml(vehicleCar)}</div>
                                <div class="vehicle-order-number">Order #${this.escapeHtml(bay.current_car?.order_number || bay.current_order_id || '')}</div>
                                <div class="vehicle-service" title="${this.escapeHtml(service)}">${this.escapeHtml(service)}</div>
                                ${nextServiceName ? `<div class="vehicle-service-next">Next: ${this.escapeHtml(nextServiceName)}</div>` : ''}
                            </div>
                        </div>
                        ${rightMeta}
                    </div>
                `;

                // Calculate stage progress
                let stagesCols = '';
                stagesList.forEach((stg, i) => {
                    const sBarClass = i < washStep ? 'completed' : i === washStep && washStep < 5 ? 'active' : '';
                    const sLblClass = i < washStep ? 'label-done' : i === washStep && washStep < 5 ? 'label-active' : '';
                    stagesCols += `
                        <div class="stage-col">
                            <div class="stage-bar ${sBarClass}"></div>
                            <div class="stage-label ${sLblClass}">${stg}</div>
                        </div>
                    `;
                });
                stageHtml = `<div class="stage-tracker">${stagesCols}</div>`;

                if (washStep >= 5 && hasNextTech) {
                    actionHtml = `
                        <div class="bay-actions-row">
                            <button type="button" class="btn-handover-purple washer-primary-action" onclick="PosApp.handleWasherHandoverToTech(${bay.id}, ${bay.current_order_id || 0}, event.currentTarget)">
                                <i class="fa-solid fa-paper-plane mr-1"></i> Handover to Tech
                            </button>
                            <button type="button" class="washer-undo-action" title="Undo last step" aria-label="Undo last step" onclick="PosApp.handleWasherStep(${bay.id}, ${bay.current_order_id || 0}, 'undo', event.currentTarget)">
                                <i class="fa-solid fa-rotate-left"></i>
                            </button>
                        </div>
                    `;
                } else {
                    const isQcPassed = washStep >= 5;
                    const nextStepLabel = stagesList[washStep] || '';
                    const buttonLabel = washStep === 4 ? 'QC Passed' : `Start ${nextStepLabel}`;
                    actionHtml = `
                        <div class="bay-actions-row">
                            ${isQcPassed ? '' : `<button type="button" class="btn-complete-green washer-primary-action" onclick="PosApp.handleWasherStep(${bay.id}, ${bay.current_order_id || 0}, 'advance', event.currentTarget)">
                                <i class="fa-solid fa-circle-check mr-1"></i> ${buttonLabel}
                            </button>`}
                            ${washStep > 0 && !isQcPassed ? `<button type="button" class="washer-undo-action" title="Undo last step" aria-label="Undo last step" onclick="PosApp.handleWasherStep(${bay.id}, ${bay.current_order_id || 0}, 'undo', event.currentTarget)">
                                <i class="fa-solid fa-rotate-left"></i>
                            </button>
                            ` : ''}
                        </div>
                    `;
                }
            }

            html += `
                <article class="bay-article ${borderClass}" id="washerBayCard-${bay.id}">
                    <div class="bay-top-row">
                        <div class="bay-id-group">
                            <div class="bay-tile ${tileClass}">${this.escapeHtml(String(bay.id))}</div>
                            <div class="bay-title-box">
                                <div class="title">${this.escapeHtml(bay.bay_name || ('Bay ' + bay.id))}</div>
                                <div class="subtitle">Wash Lane ${this.escapeHtml(String(bay.id))}</div>
                            </div>
                        </div>
                        <span class="bay-chip ${chipClass}">
                            <i class="fa-solid ${chipIcon}"></i> <span>${chipLabel}</span>
                        </span>
                    </div>

                    ${bodyHtml}
                    ${stageHtml}
                    ${actionHtml}
                </article>
            `;
        });

        container.innerHTML = html;
    }

    static bayAssignmentInFlight = new Set();
    static washerStepInFlight = new Set();

    static async handleWasherStep(bayId, orderId, operation, triggerButton = null) {
        if (String(this.currentUser?.role || '').toLowerCase() !== 'washer') return;
        const key = `${bayId}:${orderId}`;
        if (this.washerStepInFlight.has(key)) return;
        this.washerStepInFlight.add(key);
        if (triggerButton) {
            triggerButton.disabled = true;
            triggerButton.setAttribute('aria-busy', 'true');
        }
        try {
            const res = await PosApi.updateWasherStep(bayId, orderId, operation);
            if (!res?.success) {
                this.showAppAlert(res?.message || 'Could not update wash progress.');
                return;
            }
            if (res.ready_for_pickup) this.showToastNotice('QC passed. Vehicle is ready to pick up.', 'success');
            await this.fetchBaysAndQueue(true);
            await this.renderWasherScreen();
        } catch (e) {
            this.showAppAlert(e.data?.message || e.message || 'Could not update wash progress.');
        } finally {
            this.washerStepInFlight.delete(key);
            if (triggerButton?.isConnected) {
                triggerButton.disabled = false;
                triggerButton.removeAttribute('aria-busy');
            }
        }
    }

    static async handleSupervisorWasherAction(action, bayId, orderId, operation = 'advance', triggerButton = null) {
        const role = String(this.currentUser?.role || '').toLowerCase();
        if (!['cashier', 'manager', 'owner'].includes(role)) return;
        const key = `supervisor:${bayId}:${orderId}`;
        const title = action === 'handover' ? 'Authorize Tech Handover' : 'Authorize Wash Step';
        const description = action === 'handover'
            ? 'Enter a manager username and 6-digit PIN to hand this QC-passed vehicle to Tech.'
            : 'Enter a manager username and 6-digit PIN to advance this wash by one step.';
        this.requestManagerPin(title, description, async (authorization) => {
            if (this.washerStepInFlight.has(key)) return;
            this.washerStepInFlight.add(key);
            if (triggerButton) triggerButton.disabled = true;
            try {
                const result = action === 'handover'
                    ? await PosApi.supervisorWasherHandover(bayId, orderId, authorization)
                    : await PosApi.supervisorWasherStep(bayId, orderId, operation, authorization);
                if (!result?.success) throw new Error(result?.message || result?.error || 'Wash action failed.');
                this.showToastNotice(result.ready_for_pickup ? 'QC passed. Vehicle is ready for pickup.' : (result.message || 'Wash workflow updated.'), 'success');
                await this.fetchBaysAndQueue(true);
                await this.renderCashierBays();
                if (document.getElementById('queueGrid')) await this.renderJobQueue();
            } catch (error) {
                this.showAppAlert(error.data?.message || error.message || 'Could not update wash workflow.');
            } finally {
                this.washerStepInFlight.delete(key);
                if (triggerButton?.isConnected) triggerButton.disabled = false;
            }
        }, 'supervisor_wash');
    }

    static async handleWasherHandoverToTech(bayId, orderId, triggerButton = null) {
        if (String(this.currentUser?.role || '').toLowerCase() !== 'washer') return;
        if (!window.confirm('Handover this vehicle to the technical bay?')) return;
        if (triggerButton) triggerButton.disabled = true;
        try {
            const res = await PosApi.handoverWasherJobToTech(bayId, orderId);
            if (!res?.success) {
                this.showAppAlert(res?.message || 'Could not hand over this vehicle.');
                return;
            }
            this.showToastNotice(res.message || 'Vehicle handed over to Tech.', 'success');
            await this.fetchBaysAndQueue(true);
            await this.renderWasherScreen();
        } catch (e) {
            this.showAppAlert(e.data?.message || e.message || 'Could not hand over this vehicle.');
        } finally {
            if (triggerButton?.isConnected) triggerButton.disabled = false;
        }
    }

    static async handleAssignBayOneTap(bayId, orderId, plate, bayName, triggerButton = null) {
        const assignmentKey = String(orderId);
        if (this.bayAssignmentInFlight.has(assignmentKey)) return;

        this.bayAssignmentInFlight.add(assignmentKey);
        const wasDisabled = triggerButton?.disabled ?? false;
        const previousHtml = triggerButton?.innerHTML;
        if (triggerButton) {
            triggerButton.disabled = true;
            triggerButton.dataset.assigning = 'true';
            triggerButton.setAttribute('aria-busy', 'true');
            triggerButton.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Assigning…';
        }

        try {
            return await this.performAssignBayOneTap(bayId, orderId, plate, bayName);
        } finally {
            this.bayAssignmentInFlight.delete(assignmentKey);
            if (triggerButton?.isConnected) {
                triggerButton.disabled = wasDisabled;
                delete triggerButton.dataset.assigning;
                triggerButton.removeAttribute('aria-busy');
                if (previousHtml !== undefined) triggerButton.innerHTML = previousHtml;
            }
        }
    }

    static async performAssignBayOneTap(bayId, orderId, plate, bayName) {
        if (!this.isOnline) {
            this.showAppAlert(I18nManager.t('offlineAssignDisabled') || 'Offline: cannot assign bay while disconnected.');
            return;
        }

        const qcList = this.currentBaysData?.qc_queue || [];
        const isQc = qcList.some(q => parseInt(q.order_id) === parseInt(orderId));
        if (isQc) {
            this.showAppAlert(`Vehicle ${plate || ''} has already finished wash and is waiting for Quality Control on the Finishing Pad.`);
            return;
        }

        try {
            const res = await PosApi.assignBay(bayId, orderId, this.currentUser?.id);
            if (res && res.success) {
                await this.fetchBaysAndQueue();
                await this.renderJobQueue();
                const modalQueue = document.getElementById('modalQueue');
                if (modalQueue && modalQueue.classList.contains('open')) {
                    await this.refreshQueueModal();
                }
            } else {
                if (res?.error === 'PAYMENT_REQUIRED') {
                    this.showAppAlert(`Payment Required: Upfront payment is mandatory before vehicle ${plate} can enter service.`);
                    const targetOrd = Object.values(this.currentQueueOrdersMap || {}).find(o => parseInt(o.id) === parseInt(orderId) || o.order_number === orderId);
                    if (targetOrd) {
                        setTimeout(() => this.openPayOrderModal(targetOrd), 300);
                    }
                } else if (res?.error === 'RECEIPT_REQUIRED') {
                    try {
                        const ack = await PosApi.ackReceiptIssued(orderId);
                        if (ack && ack.success) {
                            const retryRes = await PosApi.assignBay(bayId, orderId, this.currentUser?.id);
                            if (retryRes && retryRes.success) {
                                this.showToastNotice(`${plate} assigned to ${bayName} (Electronic receipt issued)`, 'success');
                                await this.fetchBaysAndQueue();
                                await this.renderJobQueue();
                                const modalQueue = document.getElementById('modalQueue');
                                if (modalQueue && modalQueue.classList.contains('open')) {
                                    await this.refreshQueueModal();
                                }
                                return;
                            }
                        }
                    } catch (ackErr) {
                        console.warn('Auto ack receipt error:', ackErr);
                    }
                    this.showAppAlert(`Receipt Required: Customer electronic receipt must be issued before vehicle ${plate} can enter service.`);
                } else if (res?.error === 'OVERRIDE_REASON_REQUIRED') {
                    this.openBayOverrideModal(bayId, orderId, plate, bayName, res.message || 'Bay override required');
                    return;
                } else if (res?.error === 'BAY_ALREADY_TAKEN' || res?.error === 'BAY_BUSY') {
                    this.showAppAlert(I18nManager.t('bayAlreadyTaken') || 'Bay already taken! Another terminal or washer just occupied this bay.');
                    await this.fetchBaysAndQueue();
                } else {
                    this.showAppAlert(res?.message || 'Failed to assign bay');
                }
            }
        } catch (e) {
            console.error('Assign bay error:', e);
            const errCode = e.data?.error || '';
            const errMsg = e.data?.message || e.message || '';
            if (errCode === 'PAYMENT_REQUIRED' || errMsg.includes('PAYMENT_REQUIRED')) {
                this.showAppAlert(`Payment Required: Upfront payment is mandatory before vehicle ${plate} can enter service.`);
                const targetOrd = Object.values(this.currentQueueOrdersMap || {}).find(o => parseInt(o.id) === parseInt(orderId) || o.order_number === orderId);
                if (targetOrd) {
                    setTimeout(() => this.openPayOrderModal(targetOrd), 300);
                }
            } else if (errCode === 'RECEIPT_REQUIRED' || errMsg.includes('RECEIPT_REQUIRED')) {
                try {
                    const ack = await PosApi.ackReceiptIssued(orderId);
                    if (ack && ack.success) {
                        const retryRes = await PosApi.assignBay(bayId, orderId, this.currentUser?.id);
                        if (retryRes && retryRes.success) {
                            this.showToastNotice(`${plate} assigned to ${bayName} (Electronic receipt issued)`, 'success');
                            await this.fetchBaysAndQueue();
                            await this.renderJobQueue();
                            return;
                        }
                    }
                } catch (ackErr) {
                    console.warn('Auto ack receipt error in catch:', ackErr);
                }
                this.showAppAlert(`Receipt Required: Customer electronic receipt must be issued before vehicle ${plate} can enter service.`);
            } else if (errCode === 'OVERRIDE_REASON_REQUIRED' || errMsg.includes('OVERRIDE_REASON_REQUIRED') || errMsg.includes('override reason is required')) {
                this.openBayOverrideModal(bayId, orderId, plate, bayName, errMsg || 'Bay override required');
                return;
            } else if (errCode === 'BAY_ALREADY_TAKEN' || errMsg.includes('taken') || errMsg.includes('busy')) {
                this.showAppAlert(I18nManager.t('bayAlreadyTaken') || 'Bay already taken! Another terminal or washer just occupied this bay.');
                await this.fetchBaysAndQueue();
            } else {
                this.showAppAlert(errMsg || 'Failed to assign bay');
            }
        }
    }

    static openBayOverrideModal(bayId, orderId, plate, bayName, customMessage = '') {
        const modal = document.getElementById('modalBayOverride');
        if (!modal) {
            // Graceful fallback if modal not found
            PosApi.assignBay(bayId, orderId, { staff_id: this.currentUser?.id, reason: 'Customer requested this bay' })
                .then(r => {
                    if (r && r.success) {
                        this.showToastNotice(`${plate} assigned to ${bayName} (Override recorded)`, 'success');
                        this.fetchBaysAndQueue().then(() => this.renderJobQueue());
                    }
                });
            return;
        }

        const noticeEl = document.getElementById('bayOverrideNotice');
        const inputEl = document.getElementById('bayOverrideReasonInput');
        const bayIdEl = document.getElementById('bayOverrideBayId');
        const orderIdEl = document.getElementById('bayOverrideOrderId');
        const plateEl = document.getElementById('bayOverridePlate');
        const bayNameEl = document.getElementById('bayOverrideBayName');

        if (noticeEl) {
            noticeEl.innerHTML = `
                <div style="font-weight: 700; color: #92400e; margin-bottom: 0.35rem;">
                    <i class="fa-solid fa-circle-exclamation"></i> ${this.escapeHtml(customMessage || 'An alternative bay was selected.')}
                </div>
                <div style="font-size: 0.85rem; color: var(--text-muted);">
                    ${I18nManager.t('platePreview') || 'Vehicle'}: <strong>${this.escapeHtml(plate)}</strong> &bull; Target Bay: <strong>${this.escapeHtml(bayName)}</strong>
                </div>
            `;
        }

        if (bayIdEl) bayIdEl.value = bayId;
        if (orderIdEl) orderIdEl.value = orderId;
        if (plateEl) plateEl.value = plate;
        if (bayNameEl) bayNameEl.value = bayName;

        if (inputEl) {
            inputEl.value = 'Customer requested this bay';
            document.querySelectorAll('#modalBayOverride .btn-chip').forEach(c => {
                c.classList.toggle('active', c.getAttribute('data-reason') === 'Customer requested this bay');
            });
            setTimeout(() => {
                inputEl.focus();
                inputEl.select();
            }, 100);
        }

        modal.classList.add('open');
    }

    static async submitBayOverride() {
        const modal = document.getElementById('modalBayOverride');
        const bayId = parseInt(document.getElementById('bayOverrideBayId')?.value || 0, 10);
        const orderId = parseInt(document.getElementById('bayOverrideOrderId')?.value || 0, 10);
        const plate = document.getElementById('bayOverridePlate')?.value || '';
        const bayName = document.getElementById('bayOverrideBayName')?.value || 'Bay';
        const inputEl = document.getElementById('bayOverrideReasonInput');
        const reason = (inputEl?.value || '').trim();

        if (reason.length < 3) {
            this.showAppAlert('Please provide a valid override reason (minimum 3 characters).');
            inputEl?.focus();
            return;
        }

        try {
            const res = await PosApi.assignBay(bayId, orderId, {
                staff_id: this.currentUser?.id,
                reason: reason
            });

            if (res && res.success) {
                modal?.classList.remove('open');
                this.showToastNotice(`${plate} assigned to ${bayName} (Override recorded)`, 'success');
                await this.fetchBaysAndQueue();
                await this.renderJobQueue();
                if (typeof this.renderWasherScreen === 'function') {
                    await this.renderWasherScreen();
                }
            } else {
                this.showAppAlert(res?.message || 'Failed to assign bay');
            }
        } catch (e) {
            this.showAppAlert(e.data?.message || e.message || 'Failed to assign bay');
        }
    }

    static async handleWasherAssignBay(bayId, orderId, plate, bayName, triggerButton = null) {
        await this.handleAssignBayOneTap(bayId, orderId, plate, bayName, triggerButton);
        if (typeof this.renderWasherScreen === 'function') {
            await this.renderWasherScreen();
        }
    }

    static async openChooseBayModal(orderId, plateNumber) {
        if (!this.isOnline) {
            this.showAppAlert(I18nManager.t('offlineAssignDisabled') || 'Offline: cannot assign bay while disconnected.');
            return;
        }

        if (!this.currentBaysData || !this.currentBaysData.bays) {
            await this.fetchBaysAndQueue();
        }

        const qcList = this.currentBaysData?.qc_queue || [];
        const isQc = qcList.some(q => parseInt(q.order_id) === parseInt(orderId));
        if (isQc) {
            this.showAppAlert(`Vehicle ${plateNumber || ''} has already finished wash and is waiting for Quality Control on the Finishing Pad.`);
            return;
        }

        const modal = document.getElementById('modalChooseBay');
        const plateEl = document.getElementById('chooseBayPlate');
        const listEl = document.getElementById('chooseBayList');
        if (!modal || !listEl) return;

        if (plateEl) plateEl.textContent = plateNumber || '--';

        const bays = (this.currentBaysData?.bays || []);
        const freeBays = bays.filter(b => b.status === 'free');

        if (freeBays.length === 0) {
            this.showAppAlert(I18nManager.t('allBaysBusy') || 'All bays are currently busy! Please wait for a bay to be finished.');
            return;
        }

        const techQueue = this.currentBaysData?.technical_queue || [];
        const isTechOrder = techQueue.some(q => parseInt(q.order_id) === parseInt(orderId));

        let html = '';
        freeBays.forEach(bay => {
            const isWash = (bay.bay_type === 'wash');
            const isBayRecommended = isTechOrder ? !isWash : isWash;
            const stepNotice = isTechOrder
                ? (!isWash ? '<span style="font-size: 0.72rem; color: #ea580c; font-weight: 700;"><i class="fa-solid fa-wrench"></i> Step 1 Recommended</span>' : '<span style="font-size: 0.72rem; color: #94a3b8;"><i class="fa-solid fa-circle-info"></i> Step 2 (Wash after Bay 4)</span>')
                : (isWash ? '<span style="font-size: 0.72rem; color: #0284c7; font-weight: 700;"><i class="fa-solid fa-shower"></i> Recommended Wash Bay</span>' : '<span style="font-size: 0.72rem; color: #94a3b8;">Oil / Tech Bay</span>');

            html += `
                <div class="choose-bay-option ${isBayRecommended ? 'is-recommended' : ''}" onclick="PosApp.handleChooseBaySelect(${bay.id}, ${orderId}, '${this.escapeHtml(plateNumber)}', '${this.escapeHtml(bay.bay_name)}')">
                    <div style="display: flex; align-items: center; gap: 0.65rem;">
                        <i class="fa-solid fa-warehouse" style="color: ${isBayRecommended ? 'var(--primary)' : 'var(--text-muted)'}; font-size: 1.25rem;"></i>
                        <div>
                            <strong style="font-size: 0.95rem; color: var(--text-main); display: block;">${this.escapeHtml(bay.bay_name)}</strong>
                            <div>${stepNotice}</div>
                        </div>
                    </div>
                    <span class="bay-status-badge free"><i class="fa-solid fa-arrow-right"></i> ${I18nManager.t('assignBay') || 'Assign'}</span>
                </div>
            `;
        });

        listEl.innerHTML = html;
        modal.classList.add('open');
    }

    static async handleChooseBaySelect(bayId, orderId, plate, bayName) {
        document.getElementById('modalChooseBay')?.classList.remove('open');
        await this.handleAssignBayOneTap(bayId, orderId, plate, bayName);
        const modalQueue = document.getElementById('modalQueue');
        if (modalQueue && modalQueue.classList.contains('open')) {
            await this.refreshQueueModal();
        }
    }

    // ========================================================
    // QUEUE DRAG & DROP TO BAY ASSIGNMENT (DUAL INTERACTION)
    // ========================================================
    static setupQueueDragAndDrop() {
        const draggables = document.querySelectorAll('[data-draggable-vehicle="true"]');
        const dropBays = document.querySelectorAll('.bay-card.bay-drop-target');

        if (!draggables.length || !dropBays.length) return;

        draggables.forEach(el => {
            const handle = el.querySelector('.queue-drag-handle');
            if (handle) {
                handle.setAttribute('draggable', 'true');
            }

            const onDragStart = (e) => {
                if (!PosApp.isOnline) {
                    e.preventDefault();
                    PosApp.showToastNotice(I18nManager.t('offlineAssignDisabled') || 'Offline: cannot assign bay', 'warning');
                    return;
                }

                const orderId = el.getAttribute('data-order-id');
                const plate = el.getAttribute('data-plate');
                const orderNumber = el.getAttribute('data-order-number');

                const dragData = JSON.stringify({ orderId, plate, orderNumber });
                PosApp.activeDragPayload = { orderId, plate, orderNumber };

                if (e.dataTransfer) {
                    e.dataTransfer.setData('text/plain', dragData);
                    e.dataTransfer.setData('application/json', dragData);
                    e.dataTransfer.effectAllowed = 'move';

                    if (e.dataTransfer.setDragImage) {
                        const ghost = document.createElement('div');
                        ghost.className = 'touch-drag-ghost';
                        ghost.innerHTML = `<i class="fa-solid fa-car"></i> <span>${PosApp.escapeHtml(plate)}</span>`;
                        ghost.style.position = 'fixed';
                        ghost.style.top = '-9999px';
                        ghost.style.left = '-9999px';
                        document.body.appendChild(ghost);
                        e.dataTransfer.setDragImage(ghost, 25, 25);
                        setTimeout(() => ghost.remove(), 250);
                    }
                }

                el.classList.add('is-dragging');

                dropBays.forEach(bay => {
                    bay.classList.add('bay-dropzone-active');
                });
            };

            const onDragEnd = () => {
                el.classList.remove('is-dragging');
                PosApp.activeDragPayload = null;
                dropBays.forEach(bay => {
                    bay.classList.remove('bay-dropzone-active');
                    bay.classList.remove('drag-hover');
                });
            };

            el.addEventListener('dragstart', onDragStart);
            el.addEventListener('dragend', onDragEnd);

            if (handle) {
                handle.addEventListener('dragstart', (e) => {
                    e.stopPropagation();
                    onDragStart(e);
                });
                handle.addEventListener('dragend', onDragEnd);
            }

            // Touch Drag Support for Touchscreens & Tablets
            let touchStartX = 0;
            let touchStartY = 0;
            let touchGhost = null;
            let currentHoveredBay = null;

            const handleTouchStart = (e) => {
                if (!PosApp.isOnline) return;
                const touch = e.touches[0];
                touchStartX = touch.clientX;
                touchStartY = touch.clientY;
            };

            const handleTouchMove = (e) => {
                if (!PosApp.isOnline) return;
                const touch = e.touches[0];
                const dx = touch.clientX - touchStartX;
                const dy = touch.clientY - touchStartY;

                // Threshold to initiate touch drag
                if (!touchGhost && (Math.abs(dx) > 12 || Math.abs(dy) > 12)) {
                    const plate = el.getAttribute('data-plate') || 'Vehicle';
                    touchGhost = document.createElement('div');
                    touchGhost.className = 'touch-drag-ghost';
                    touchGhost.innerHTML = `<i class="fa-solid fa-car"></i> <span>${PosApp.escapeHtml(plate)}</span>`;
                    document.body.appendChild(touchGhost);
                    dropBays.forEach(bay => bay.classList.add('bay-dropzone-active'));
                }

                if (touchGhost) {
                    touchGhost.style.left = touch.clientX + 'px';
                    touchGhost.style.top = touch.clientY + 'px';

                    touchGhost.style.display = 'none';
                    const elemUnder = document.elementFromPoint(touch.clientX, touch.clientY);
                    touchGhost.style.display = 'flex';

                    const targetBay = elemUnder ? elemUnder.closest('.bay-card.bay-drop-target') : null;
                    if (targetBay !== currentHoveredBay) {
                        if (currentHoveredBay) currentHoveredBay.classList.remove('drag-hover');
                        currentHoveredBay = targetBay;
                        if (currentHoveredBay) currentHoveredBay.classList.add('drag-hover');
                    }
                }
            };

            const handleTouchEnd = async () => {
                if (touchGhost) {
                    touchGhost.remove();
                    touchGhost = null;
                }
                dropBays.forEach(bay => {
                    bay.classList.remove('bay-dropzone-active');
                    bay.classList.remove('drag-hover');
                });

                if (currentHoveredBay) {
                    const bayId = parseInt(currentHoveredBay.getAttribute('data-bay-id'), 10);
                    const bayName = currentHoveredBay.getAttribute('data-bay-name') || ('Bay ' + bayId);
                    const orderId = el.getAttribute('data-order-id');
                    const plate = el.getAttribute('data-plate');
                    currentHoveredBay = null;
                    if (bayId && orderId) {
                        await PosApp.handleAssignBayOneTap(bayId, orderId, plate, bayName);
                    }
                }
            };

            const touchTarget = handle || el;
            touchTarget.addEventListener('touchstart', handleTouchStart, { passive: true });
            touchTarget.addEventListener('touchmove', handleTouchMove, { passive: true });
            touchTarget.addEventListener('touchend', handleTouchEnd);
        });

        // Attach Drop Handlers on Available Bays
        dropBays.forEach(bay => {
            bay.addEventListener('dragover', (e) => {
                e.preventDefault();
                if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                bay.classList.add('drag-hover');
            });

            bay.addEventListener('dragenter', (e) => {
                e.preventDefault();
                bay.classList.add('drag-hover');
            });

            bay.addEventListener('dragleave', (e) => {
                if (!bay.contains(e.relatedTarget)) {
                    bay.classList.remove('drag-hover');
                }
            });

            bay.addEventListener('drop', async (e) => {
                e.preventDefault();
                bay.classList.remove('drag-hover');
                dropBays.forEach(b => b.classList.remove('bay-dropzone-active'));

                let payload = null;
                try {
                    const raw = e.dataTransfer ? (e.dataTransfer.getData('text/plain') || e.dataTransfer.getData('application/json')) : null;
                    if (raw) payload = JSON.parse(raw);
                } catch (err) {
                    console.warn('Failed to parse dropped vehicle payload:', err);
                }

                if (!payload) {
                    payload = PosApp.activeDragPayload;
                }

                if (!payload || !payload.orderId) return;

                const bayId = parseInt(bay.getAttribute('data-bay-id'), 10);
                const bayName = bay.getAttribute('data-bay-name') || ('Bay ' + bayId);
                const orderId = payload.orderId;
                const plate = payload.plate || '';

                if (bayId && orderId) {
                    await PosApp.handleAssignBayOneTap(bayId, orderId, plate, bayName);
                }
            });
        });
    }

    static async handleCustomerArrived(orderId, plateNumber) {
        if (!this.isOnline) {
            this.showAppAlert(I18nManager.t('offlineShowingSavedData') || 'Offline: Customer arrival cannot be registered while disconnected.');
            return;
        }

        try {
            const res = await PosApi.markCustomerArrived(orderId, plateNumber, this.currentUser?.id);
            if (res && res.success) {
                await this.fetchBaysAndQueue();
                await this.renderJobQueue();
            } else {
                this.showAppAlert(res?.message || 'Failed to register customer arrival');
            }
        } catch (e) {
            this.showAppAlert(e.data?.message || e.message || 'Failed to register customer arrival');
        }
    }

    static async handlePassQc(orderId, plateNumber) {
        if (!this.isOnline) {
            this.showAppAlert('Offline: QC inspection cannot be approved while disconnected.');
            return;
        }

        try {
            const res = await PosApi.request('pass_qc', {
                order_id: orderId,
                staff_id: this.currentUser?.id || 1,
                checklist: ['exterior_wash', 'interior_vacuum', 'wheels_tires', 'mirrors_glass', 'wipe_down'],
                qc_notes: 'QC passed at POS counter'
            });
            if (res && res.success) {
                this.showToastNotice(`Vehicle ${plateNumber}: QC passed! Ready for customer handover.`, 'success');
                await this.fetchBaysAndQueue();
                await this.renderJobQueue();
            } else {
                this.showAppAlert(res?.message || 'Failed to approve QC inspection');
            }
        } catch (e) {
            this.showAppAlert(e.data?.message || e.message || 'Failed to approve QC inspection');
        }
    }

    static getQueueViewMode() {
        return localStorage.getItem('pos_queue_view_mode') || 'list';
    }

    static setQueueViewMode(mode) {
        const validMode = (mode === 'grid') ? 'grid' : 'list';
        try {
            localStorage.setItem('pos_queue_view_mode', validMode);
        } catch (e) {
            console.warn('Could not save queue view mode', e);
        }
        const btnList = document.getElementById('btnQueueViewList');
        const btnGrid = document.getElementById('btnQueueViewGrid');
        if (btnList && btnGrid) {
            btnList.classList.toggle('active', validMode === 'list');
            btnGrid.classList.toggle('active', validMode === 'grid');
        }
        const grid = document.getElementById('queueGrid');
        if (grid) {
            grid.classList.toggle('is-list-view', validMode === 'list');
        }
        this.renderJobQueue();
    }

    static getQueueFilterTab() {
        return localStorage.getItem('pos_queue_filter_tab') || 'waiting';
    }

    static setQueueFilterTab(tab) {
        const validTab = ['waiting', 'ready', 'all'].includes(tab) ? tab : 'waiting';
        try {
            localStorage.setItem('pos_queue_filter_tab', validTab);
        } catch (e) {
            console.warn('Could not save queue filter tab', e);
        }
        document.querySelectorAll('.btn-queue-tab').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-tab') === validTab);
        });
        this.renderJobQueue();
    }

    static queueSearchQuery = '';

    static filterQueueRealtime(query) {
        this.queueSearchQuery = (query || '').trim().toLowerCase();
        const rows = document.querySelectorAll('.queue-list-table tbody tr');
        const cards = document.querySelectorAll('.queue-grid .queue-card');

        if (!this.queueSearchQuery) {
            rows.forEach(r => r.style.display = '');
            cards.forEach(c => c.style.display = '');
            return;
        }

        const q = this.queueSearchQuery;
        rows.forEach(r => {
            const text = (r.textContent || '').toLowerCase();
            r.style.display = text.includes(q) ? '' : 'none';
        });
        cards.forEach(c => {
            const text = (c.textContent || '').toLowerCase();
            c.style.display = text.includes(q) ? '' : 'none';
        });
    }

    static async handleCompletePickup(orderNumber, plateNumber = '') {
        try {
            await this.updateJobStatus(orderNumber, 'paid');
            const successMsg = plateNumber
                ? `${plateNumber}: ${I18nManager.t('handoverSuccess') || 'Vehicle handed over to customer successfully!'}`
                : (I18nManager.t('handoverSuccess') || 'Vehicle handed over to customer successfully!');
            this.showToastNotice(successMsg, 'success');
        } catch (e) {
            console.error('Handover error:', e);
            this.showAppAlert(e.data?.message || e.message || 'Failed to complete vehicle handover');
        }
    }

    // ========================================================
    // JOB QUEUE BOARD (Live updates from web and staff - Requirements 6, 7, 8, 9)
    static async renderJobQueue(skipBayRefresh = false) {
        const grid = document.getElementById('queueGrid');
        if (!grid) return;

        const viewMode = this.getQueueViewMode();
        grid.classList.toggle('is-list-view', viewMode === 'list');

        const btnList = document.getElementById('btnQueueViewList');
        const btnGrid = document.getElementById('btnQueueViewGrid');
        if (btnList && btnGrid) {
            btnList.classList.toggle('active', viewMode === 'list');
            btnGrid.classList.toggle('active', viewMode === 'grid');
        }

        const errorBanner = document.getElementById('queueErrorBanner');
        const offlineBanner = document.getElementById('queueOfflineBanner');
        if (errorBanner) errorBanner.style.display = 'none';
        if (offlineBanner) offlineBanner.style.display = 'none';

        // Requirement 1 & 4: Fetch bays and queue data
        if (!skipBayRefresh) {
            await this.fetchBaysAndQueue(true);
        }
        // Proposal 4: Check for stale waiting orders from previous days
        this.checkStaleOrders();

        let orders = [];
        let isOfflineFallback = false;

        if (this.isOnline) {
            try {
                const res = await PosApi.getQueue();
                if (res && res.success && Array.isArray(res.orders)) {
                    orders = res.orders;
                    PosStorage.setSyncedOrders(orders);
                } else {
                    throw new Error(res?.message || 'Failed to load queue');
                }
            } catch (e) {
                console.warn('Queue fetch error:', e);
                if (e.isOffline || !navigator.onLine || !this.isOnline || e.message === 'NETWORK_OFFLINE') {
                    isOfflineFallback = true;
                    if (offlineBanner) offlineBanner.style.display = 'flex';
                    // Requirement 6: Offline fallback show only active jobs (waiting, washing, finished)
                    const localOrders = PosStorage.getSyncedOrders() || [];
                    orders = localOrders.filter(o => ['waiting', 'washing', 'finished'].includes(o.status || 'waiting'));
                } else {
                    // Requirement 6: Show clear error message with retry button, NOT "no jobs"
                    if (errorBanner) {
                        const errText = document.getElementById('queueErrorText');
                        if (errText) errText.textContent = e.data?.message || e.message || I18nManager.t('queueLoadError') || 'Failed to fetch queue from Back Office';
                        errorBanner.style.display = 'flex';
                    }
                    grid.innerHTML = '';
                    return;
                }
            }
        } else {
            isOfflineFallback = true;
            if (offlineBanner) offlineBanner.style.display = 'flex';
            // Requirement 6: Offline fallback show only active jobs (waiting, washing, finished)
            const localOrders = PosStorage.getSyncedOrders() || [];
            orders = localOrders.filter(o => ['waiting', 'washing', 'finished'].includes(o.status || 'waiting'));
        }

        // Requirement 7: Merge pending offline status changes
        const offlineQueue = PosStorage.getOfflineStatusQueue();
        const offlineStatusMap = {};
        offlineQueue.forEach(item => {
            offlineStatusMap[item.orderNumber] = item.status;
        });

        this.currentQueueOrdersMap = {};

        orders.forEach(ord => {
            if (offlineStatusMap[ord.order_number]) {
                ord.status = offlineStatusMap[ord.order_number];
                ord._isPendingSync = true;
            }
            this.currentQueueOrdersMap[ord.order_number] = ord;
        });

        // Include every item from the authoritative bay queues even if the
        // general order endpoint omitted an older or specially routed order.
        const liveQueueItems = [
            ...(this.currentBaysData?.wash_queue || []),
            ...(this.currentBaysData?.technical_queue || [])
        ];
        liveQueueItems.forEach(item => {
            const itemOrderId = Number(item.order_id || item.id || 0);
            const itemOrderNumber = item.order_number || '';
            let order = orders.find(o => (itemOrderId && Number(o.id || o.order_id || 0) === itemOrderId) || (itemOrderNumber && o.order_number === itemOrderNumber));
            if (!order) {
                order = {
                    id: itemOrderId,
                    order_id: itemOrderId,
                    order_number: itemOrderNumber || (itemOrderId ? `ORD-${itemOrderId}` : 'Order'),
                    total_usd: Number(item.total_usd || 0),
                    payment_status: item.payment_status || 'unpaid'
                };
                orders.push(order);
            }
            order.id = Number(order.id || itemOrderId);
            order.order_number = order.order_number || itemOrderNumber || (itemOrderId ? `ORD-${itemOrderId}` : 'Order');
            order.plate_number = order.plate_number || item.plate_number || '';
            order.customer_name = order.customer_name || item.customer_name || 'Registered Customer';
            order.vehicle_type = order.vehicle_type || item.vehicle_type || '';
            order.item_names = order.item_names || item.item_names || item.service_names || item.active_task?.title || '';
            order.status = order.status || item.status || 'waiting';
            order.bay_id = order.bay_id || item.bay_id || null;
            order.bay_name = order.bay_name || item.bay_name || '';
            order.in_bay_minutes = Number(order.in_bay_minutes ?? item.in_bay_minutes ?? item.duration_minutes ?? 0);
            order.arrived_at = order.arrived_at || item.arrived_at || item.created_at || null;
            this.currentQueueOrdersMap[order.order_number] = order;
        });

        // The order queue API intentionally omits orders that are already assigned
        // to a bay. Merge the authoritative bay snapshot so the cashier queue shows
        // the same active vehicles as the bay cards, including older active orders.
        const activeBays = (this.currentBaysData?.bays || []).filter(b =>
            b.status !== 'free' && Number(b.current_order_id || b.current_car?.order_id || 0) > 0
        );
        activeBays.forEach(bay => {
            const car = bay.current_car || {};
            const orderId = Number(bay.current_order_id || car.order_id || 0);
            const orderNumber = bay.order_number || car.order_number || '';
            let order = orders.find(o => Number(o.id || o.order_id || 0) === orderId || (orderNumber && o.order_number === orderNumber));
            if (!order) {
                order = {
                    id: orderId,
                    order_id: orderId,
                    order_number: orderNumber || `ORD-${orderId}`,
                    total_usd: 0,
                    payment_status: car.payment_status || 'unpaid'
                };
                orders.push(order);
            }
            order.id = Number(order.id || orderId);
            order.status = 'washing';
            order.bay_id = Number(bay.id);
            order.bay_name = bay.bay_name || `Bay ${bay.bay_number || bay.id}`;
            order.plate_number = order.plate_number || car.plate_number || bay.plate_number || '';
            if (!order.customer_name || /^(walk[ -]?in|guest)$/i.test(String(order.customer_name).trim())) {
                order.customer_name = car.customer_name || bay.customer_name || 'Registered Customer';
            }
            order.vehicle_type = order.vehicle_type || car.vehicle_type || bay.vehicle_type || '';
            order.item_names = order.item_names || car.service_names || bay.service_names || '';
            order.in_bay_minutes = Number(bay.in_bay_minutes ?? bay.duration_minutes ?? car.duration_minutes ?? 0);
            order.current_task_type = order.current_task_type || (bay.bay_type === 'oil_change' ? 'oil_change' : 'wash');
            order.order_number = order.order_number || orderNumber || `ORD-${orderId}`;
            this.currentQueueOrdersMap[order.order_number] = order;
        });

        const activeQueueIds = new Set([
            ...(this.currentBaysData?.wash_queue || []),
            ...(this.currentBaysData?.technical_queue || [])
        ].map(item => Number(item.order_id || item.id || 0)).filter(Boolean));
        const allOrders = orders.filter(o => (o.status || '').toLowerCase() !== 'cancelled');
        const waitingOrders = allOrders.filter(o => {
            const status = (o.status || 'waiting').toLowerCase();
            return ['waiting', 'washing', 'confirmed'].includes(status) || !!o.bay_id || activeQueueIds.has(Number(o.id || o.order_id || 0));
        });
        const readyOrders = allOrders.filter(o => {
            const status = (o.status || '').toLowerCase();
            return !o.bay_id && (status === 'finished' || status === 'paid');
        });
        const countWaitingEl = document.getElementById('tabCountWaiting');
        const countReadyEl = document.getElementById('tabCountReady');
        const countAllEl = document.getElementById('tabCountAll');
        const queueTotalBadge = document.getElementById('queueTotalWaitingBadge');

        // Tab Counts & Separation:
        // 'waiting': vehicles waiting to be assigned to bay or currently in service
        // 'ready': vehicles where service/waiting is done and are ready for pickup
        // 'all': all active non-cancelled jobs
        if (countWaitingEl) countWaitingEl.textContent = waitingOrders.length;
        if (countReadyEl) countReadyEl.textContent = readyOrders.length;
        if (countAllEl) countAllEl.textContent = allOrders.length;
        if (queueTotalBadge) queueTotalBadge.textContent = waitingOrders.length;

        const activeTab = this.getQueueFilterTab();
        document.querySelectorAll('.btn-queue-tab').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-tab') === activeTab);
        });

        let ordersToRender = waitingOrders;
        if (activeTab === 'ready') {
            ordersToRender = readyOrders;
        } else if (activeTab === 'all') {
            ordersToRender = allOrders;
        }

        if (ordersToRender.length === 0) {
            let emptyMsg = I18nManager.t('noActiveQueue') || 'No active wash or service jobs currently in queue.';
            if (activeTab === 'waiting') {
                emptyMsg = I18nManager.t('noWaitingCars') || 'No vehicles waiting or currently in service.';
            } else if (activeTab === 'ready') {
                emptyMsg = I18nManager.t('noReadyCars') || 'No vehicles currently ready for pickup.';
            }
            grid.innerHTML = `
                <div style="grid-column: 1 / -1; text-align: center; padding: 3rem; color: var(--text-muted); background: #ffffff; border: 1.5px solid var(--border-color, #e2e8f0); border-radius: 12px;">
                    <i class="fa-solid ${activeTab === 'ready' ? 'fa-car-side' : 'fa-car-wash'}" style="font-size: 2.5rem; opacity: 0.3; margin-bottom: 0.5rem; display: block;"></i>
                    <p style="margin: 0; font-weight: 700;">${emptyMsg}</p>
                </div>
            `;
            return;
        }

        // Map queue positions from back office
        const washQueue = this.currentBaysData?.wash_queue || [];
        const techQueue = this.currentBaysData?.technical_queue || [];
        const qcQueue = this.currentBaysData?.qc_queue || this.currentBaysData?.finishing_pad_queue || [];
        const queueMap = {};
        [...washQueue, ...techQueue, ...qcQueue].forEach(q => {
            if (q.order_number) queueMap[q.order_number] = q;
            if (q.order_id) queueMap[q.order_id] = q;
        });

        let gridCardsHtml = '';
        let listRowsHtml = '';
        const isCashier = (this.currentUser?.role || '').toLowerCase() === 'cashier';
        ordersToRender.forEach((ord, idx) => {
            const status = ord.status || (ord.is_paid ? 'paid' : 'waiting');
            const isCancelled = (status === 'cancelled');
            const isPaidStatus = (ord.payment_status === 'paid' || status === 'paid') && !isCancelled;
            const isUnpaid = !isPaidStatus && !isCancelled;
            const isReadyToPay = (status === 'finished' && isUnpaid);

            let badgeClass = 'waiting';
            let badgeIcon = 'fa-hourglass-half';
            let statusText = status.toUpperCase();

            // Position & Waiting Status Badge
            const qItem = queueMap[ord.order_number] || queueMap[ord.id];
            const isAtFinishingPad = (ord.current_task_type === 'qc' || qItem?.active_task?.task_type === 'qc' || qItem?.task_type === 'qc');
            const assignedBayId = ord.bay_id ? parseInt(ord.bay_id, 10) : null;
            const assignedBay = assignedBayId ? (this.currentBaysData?.bays?.find(b => parseInt(b.id, 10) === assignedBayId)) : null;
            const isInBay = !!assignedBayId;
            const isMechanicalWorking = (ord.repair_status === 'working' || (isInBay && assignedBay?.bay_type === 'oil_change'));
            let positionBadgeHtml = '';

            if (isInBay && isMechanicalWorking) {
                badgeClass = 'working';
                badgeIcon = 'fa-wrench';
                statusText = I18nManager.t('statusInService') || 'IN SERVICE';
                positionBadgeHtml = `<span class="queue-pos-badge in-bay"><i class="fa-solid fa-wrench"></i> ${this.escapeHtml(assignedBay?.bay_name || 'Oil Change Bay')}</span>`;
            } else if (isInBay) {
                badgeClass = 'washing';
                badgeIcon = 'fa-spinner fa-spin';
                statusText = I18nManager.t('statusWashing') || 'WASHING';
                const bName = assignedBay?.bay_name || (assignedBayId ? ('Bay ' + assignedBayId) : 'Wash Bay');
                positionBadgeHtml = `<span class="queue-pos-badge in-bay"><i class="fa-solid fa-shower"></i> ${this.escapeHtml(bName)}</span>`;
            } else if (isAtFinishingPad) {
                badgeClass = 'finishing-pad';
                badgeIcon = 'fa-sparkles';
                statusText = I18nManager.t('finishingPadQc') || 'FINISHING PAD (QC)';
                positionBadgeHtml = `<span class="queue-pos-badge qc"><i class="fa-solid fa-sparkles"></i> Finishing Pad (QC)</span>`;
            } else if (status === 'washing') {
                badgeClass = 'washing';
                badgeIcon = 'fa-spinner fa-spin';
                statusText = I18nManager.t('statusWashing') || 'WASHING';
                const bName = assignedBay?.bay_name || (assignedBayId ? ('Bay ' + assignedBayId) : 'Wash Bay');
                positionBadgeHtml = `<span class="queue-pos-badge in-bay"><i class="fa-solid fa-shower"></i> ${this.escapeHtml(bName)}</span>`;
            } else if (status === 'finished') {
                badgeClass = isPaidStatus ? 'finished badge-ready-pickup' : 'finished badge-ready-to-pay';
                badgeIcon = 'fa-circle-check';
                statusText = isPaidStatus ? (I18nManager.t('readyForPickup') || 'Ready for Pickup') : (I18nManager.t('readyToPay') || 'Ready to pay');
            } else if (status === 'paid') {
                badgeClass = 'paid';
                badgeIcon = 'fa-receipt';
                statusText = I18nManager.t('statusPaid') || 'PAID';
            } else if (status === 'cancelled') {
                badgeClass = 'cancelled';
                badgeIcon = 'fa-ban';
                statusText = I18nManager.t('statusCancelled') || 'CANCELLED';
            } else {
                statusText = I18nManager.t('statusWaiting') || 'WAITING';
                if (qItem) {
                    if (qItem.position === 1 || qItem.is_next) {
                        positionBadgeHtml = `<span class="queue-pos-badge next" style="white-space: nowrap;"><i class="fa-solid fa-bolt"></i> 1st (${I18nManager.t('nextInLine') || 'Next'})</span>`;
                    } else {
                        positionBadgeHtml = `<span class="queue-pos-badge pos-sub">${qItem.position_label || (qItem.position + 'th')}</span>`;
                    }
                } else if (!ord.arrived_at) {
                    positionBadgeHtml = `<span class="queue-pos-badge not-arrived"><i class="fa-regular fa-clock"></i> Not Arrived</span>`;
                }
            }

            let nextActionBtn = '';
            if (isInBay && !isMechanicalWorking) {
                const washStep = Number(assignedBay?.current_car?.wash_step ?? assignedBay?.wash_step ?? 0);
                const isHandover = washStep >= 5;
                const washLabels = ['Pre-rinse', 'Foam', 'Scrub', 'Dry & Shine', 'QC'];
                const buttonLabel = isHandover ? 'Handover to Tech' : (washStep === 4 ? 'QC Passed' : `Start ${washLabels[washStep] || 'Pre-rinse'}`);
                nextActionBtn = `
                    <button type="button" class="btn btn-outline btn-sm" style="border-color: #bbf7d0; color: #166534; font-weight: 700; background: #ffffff;" data-action="supervisor-wash-step" data-supervisor-action="${isHandover ? 'handover' : 'advance'}" data-bay-id="${assignedBayId || ''}" data-order-id="${ord.id || 0}" data-order-number="${this.escapeHtml(ord.order_number)}" data-plate="${this.escapeHtml(ord.plate_number)}">
                        <i class="fa-solid ${isHandover ? 'fa-share' : 'fa-circle-check'}"></i> ${buttonLabel} (Manager PIN)
                    </button>
                `;
            } else if (isAtFinishingPad) {
                nextActionBtn = `
                    <button type="button" class="btn btn-sm btn-action-assign" data-action="pass-qc" data-order-number="${this.escapeHtml(ord.order_number)}" data-order-id="${ord.id || 0}" data-plate="${this.escapeHtml(ord.plate_number)}">
                        <i class="fa-solid fa-clipboard-check"></i> ${I18nManager.t('passQcHandover') || 'Pass QC & Handover'}
                    </button>
                `;
            } else if (isInBay && isMechanicalWorking) {
                nextActionBtn = '<span class="queue-action-note">Technician completes this job from the Mechanic Workstation.</span>';
            } else if (status === 'washing') {
                nextActionBtn = '<span class="queue-action-note">Wash progress is managed from the assigned bay.</span>';
            } else if (status === 'waiting') {
                if (!ord.arrived_at && !qItem) {
                    // Requirement 1: Customer arrived button
                    nextActionBtn = `
                        <button type="button" class="btn btn-outline btn-sm" style="color: #334155; border-color: #cbd5e1; font-weight: 700;" data-action="customer-arrived" data-order-number="${this.escapeHtml(ord.order_number)}" data-order-id="${ord.id || 0}" data-plate="${this.escapeHtml(ord.plate_number)}">
                            <i class="fa-solid fa-car-side"></i> ${I18nManager.t('customerArrived') || 'Customer Arrived'}
                        </button>
                    `;
                } else {
                    // Requirement 2: Assign bay button
                    nextActionBtn = `
                        <button type="button" class="btn btn-action-assign btn-sm" ${!this.isOnline ? 'disabled title="Offline"' : ''} data-action="assign-bay-modal" data-order-number="${this.escapeHtml(ord.order_number)}" data-order-id="${ord.id || 0}" data-plate="${this.escapeHtml(ord.plate_number)}">
                            <i class="fa-solid fa-warehouse"></i> <span>${I18nManager.t('assignBay') || 'Assign Bay'}</span>
                        </button>
                    `;
                }
            } else if (status === 'finished') {
                nextActionBtn = isPaidStatus
                    ? `
                        <button type="button" class="btn btn-sm btn-handover-pickup" data-action="complete-pickup" data-order-number="${this.escapeHtml(ord.order_number)}" data-plate="${this.escapeHtml(ord.plate_number)}">
                            <i class="fa-solid fa-car-side"></i> <span>${I18nManager.t('handoverCar') || 'Vehicle Picked Up'}</span>
                        </button>
                    `
                    : `
                        <button type="button" class="btn btn-sm btn-queue-pay is-ready-to-pay" data-action="pay-order" data-order-number="${this.escapeHtml(ord.order_number)}">
                            <i class="fa-solid fa-dollar-sign"></i> <span>${I18nManager.t('payAndHandover') || 'Pay & Handover'}</span>
                        </button>
                    `;
            } else if (status === 'paid') {
                nextActionBtn = `<span style="font-size: 0.8rem; font-weight: 700; color: var(--text-muted);"><i class="fa-solid fa-receipt"></i> ${I18nManager.t('completedPaid') || 'Completed & Paid'}</span>`;
            } else if (status === 'cancelled') {
                nextActionBtn = `<span style="font-size: 0.8rem; font-weight: 700; color: var(--danger);"><i class="fa-solid fa-ban"></i> ${I18nManager.t('cancelled') || 'Cancelled'}</span>`;
            }

            const totalNum = parseFloat(ord.total_usd || 0);
            const totalKhrVal = Math.round(totalNum * (this.exchangeRate || 4100));

            const pendingBadgeHtml = ord._isPendingSync ? `<span class="queue-badge-sync" title="Pending Sync"><i class="fa-solid fa-cloud-arrow-up"></i> ${I18nManager.t('pendingSyncBadge') || 'Pending Sync'}</span>` : '';
            const receiptPendingBadge = (!ord.receipt_printed_at && status !== 'cancelled') ? `<span class="queue-badge-receipt" title="Receipt Pending"><i class="fa-solid fa-receipt"></i> ${I18nManager.t('receiptPendingBadge') || 'Receipt Pending'}</span>` : '';

            // Section 4: Parse services as chips
            const rawServices = ord.item_names ? ord.item_names.split(',').map(s => s.trim()).filter(Boolean) : [];
            const servicesChipsHtml = rawServices.length > 0
                ? rawServices.map(s => `<span class="queue-service-chip"><i class="fa-solid fa-check"></i> ${this.escapeHtml(s)}</span>`).join('')
                : `<span class="queue-service-chip is-muted">${I18nManager.t('noServicesSelected') || 'Standard Wash & Service'}</span>`;
            const inBayElapsed = Number(ord.in_bay_minutes ?? assignedBay?.in_bay_minutes ?? 0);
            const workTimeHtml = isInBay
                ? `<span style="font-size:0.7rem;color:var(--text-muted);"><i class="fa-regular fa-clock"></i> ${inBayElapsed} min in bay</span>`
                : (qItem?.wait_minutes != null ? `<span style="font-size:0.7rem;color:var(--text-muted);"><i class="fa-regular fa-clock"></i> ${Number(qItem.wait_minutes)} min waiting</span>` : '');

            // Common action buttons markup
            const actionButtonsHtml = `
                ${nextActionBtn}

                ${(!isCancelled && isUnpaid && status !== 'finished') ? `
                    <button type="button" class="btn btn-sm btn-queue-pay ${isReadyToPay ? 'is-ready-to-pay' : ''}" data-action="pay-order" data-order-number="${this.escapeHtml(ord.order_number)}">
                        <i class="fa-solid fa-dollar-sign"></i> <span>${I18nManager.t('payOrder') || (isReadyToPay ? 'Pay / Checkout' : 'Pay Order')}</span>
                    </button>
                ` : ''}

                ${(!isCancelled && !isCashier) ? `
                    <button type="button" class="btn btn-icon-round text-danger" data-action="cancel-order" data-order-number="${this.escapeHtml(ord.order_number)}" title="${I18nManager.t('cancelBtn') || 'Cancel'}">
                        <i class="fa-solid fa-ban"></i>
                    </button>
                ` : ''}

                <button type="button" class="btn btn-icon-round" data-action="reprint-receipt" data-order-number="${this.escapeHtml(ord.order_number)}" title="Reprint Receipt">
                    <i class="fa-solid fa-print"></i>
                </button>
                <button type="button" class="btn btn-icon-round" data-action="print-ticket" data-order-number="${this.escapeHtml(ord.order_number)}" title="Print Washer Ticket">
                    <i class="fa-solid fa-ticket"></i>
                </button>
            `;

            // Build List View Row HTML
            let posCellHtml = positionBadgeHtml;
            if (!posCellHtml) {
                if (status === 'finished') {
                    posCellHtml = `<span class="queue-pos-badge done"><i class="fa-solid fa-flag-checkered"></i> Done</span>`;
                } else if (status === 'paid') {
                    posCellHtml = `<span class="queue-pos-badge paid"><i class="fa-solid fa-check"></i> Paid</span>`;
                } else {
                    posCellHtml = `<span class="queue-pos-badge pos-sub">#${idx + 1}</span>`;
                }
            }

            const isWaitingToAssign = (!isCancelled && !isInBay && !isAtFinishingPad && this.isOnline && (!ord.bay_id || ord.bay_id == 0) && status !== 'washing' && status !== 'finished' && (ord.arrived_at || qItem || status === 'waiting' || status === 'confirmed' || isPaidStatus));
            const draggableRowAttrs = isWaitingToAssign
                ? `draggable="true" data-draggable-vehicle="true" data-order-id="${ord.id || 0}" data-order-number="${this.escapeHtml(ord.order_number)}" data-plate="${this.escapeHtml(ord.plate_number || '')}" class="queue-row-draggable ${isReadyToPay ? 'is-ready-to-pay' : ''}" title="${I18nManager.t('dragDropToAssign') || 'Drag to assign bay'}"`
                : `class="${isReadyToPay ? 'is-ready-to-pay' : ''} ${isCancelled ? 'is-cancelled' : ''}"`;

            listRowsHtml += `
                <tr ${draggableRowAttrs}>
                    <td class="col-pos">
                        ${posCellHtml}
                    </td>
                    <td class="col-plate">
                        <div style="display: flex; align-items: center; gap: 0.35rem;">
                            ${isWaitingToAssign ? `<i class="fa-solid fa-grip-vertical queue-drag-handle" title="${I18nManager.t('dragDropToAssign') || 'Drag to assign bay'}"></i>` : ''}
                            <span class="queue-list-plate"><i class="fa-solid fa-car"></i> ${this.escapeHtml(ord.plate_number || 'N/A')}</span>
                        </div>
                    </td>
                    <td class="col-info">
                        <div style="font-weight: 800; color: var(--text-main); font-size: 0.86rem; line-height: 1.2;">${this.formatCustomerName(ord.customer_name)}</div>
                        <div style="font-size: 0.72rem; color: var(--text-muted); margin-top: 1px;">
                            <span>#${this.escapeHtml(ord.order_number)}</span>
                            ${ord.vehicle_type ? ` &bull; <span>${this.escapeHtml(ord.vehicle_type)}</span>` : ''}
                        </div>
                    </td>
                    <td class="col-services">
                        <div class="queue-list-chips">
                            ${servicesChipsHtml}
                        </div>
                    </td>
                    <td class="col-status">
                        <div style="display: flex; flex-direction: column; gap: 2px; align-items: flex-start; white-space: nowrap;">
                            <span class="queue-badge ${badgeClass}" style="white-space: nowrap !important; font-size: 0.72rem !important; padding: 2px 7px !important;"><i class="fa-solid ${badgeIcon}"></i> <span>${statusText}</span></span>
                            ${workTimeHtml}
                            ${pendingBadgeHtml}
                            ${receiptPendingBadge}
                        </div>
                    </td>
                    <td class="col-financial">
                        <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 1px;">
                            <div style="display: flex; align-items: center; gap: 0.35rem;">
                                <span style="font-weight: 850; font-size: 0.92rem; color: #0f172a;">$${totalNum.toFixed(2)}</span>
                                <span class="queue-payment-pill ${isPaidStatus ? 'is-paid' : 'is-unpaid'}" style="font-size: 0.68rem; padding: 1px 6px;">
                                    <i class="fa-solid ${isPaidStatus ? 'fa-circle-check' : 'fa-circle-exclamation'}"></i>
                                    <span>${isPaidStatus ? (I18nManager.t('statusPaid') || 'Paid') : (I18nManager.t('statusUnpaid') || 'Unpaid')}</span>
                                </span>
                            </div>
                            <div style="font-size: 0.72rem; color: var(--text-muted);">${totalKhrVal.toLocaleString()} ៛</div>
                        </div>
                    </td>
                    <td class="col-actions">
                        <div class="queue-actions-group">
                            ${actionButtonsHtml}
                        </div>
                    </td>
                </tr>
            `;

            const draggableCardAttrs = isWaitingToAssign
                ? `draggable="true" data-draggable-vehicle="true" data-order-id="${ord.id || 0}" data-order-number="${this.escapeHtml(ord.order_number)}" data-plate="${this.escapeHtml(ord.plate_number || '')}" class="queue-card queue-card-draggable ${isCancelled ? 'is-cancelled' : ''} ${isReadyToPay ? 'is-ready-to-pay' : ''}" title="${I18nManager.t('dragDropToAssign') || 'Drag to assign bay'}"`
                : `class="queue-card ${isCancelled ? 'is-cancelled' : ''} ${isReadyToPay ? 'is-ready-to-pay' : ''}"`;

            // Build Modern Compact Grid Card HTML
            gridCardsHtml += `
                <div ${draggableCardAttrs}>
                    <!-- Row 1: Vehicle Plate & Queue Position -->
                    <div class="queue-card-header">
                        <div class="queue-plate-wrap">
                            ${isWaitingToAssign ? `<i class="fa-solid fa-grip-vertical queue-drag-handle" style="margin-right: 0.25rem;"></i>` : '<i class="fa-solid fa-car-side queue-plate-icon"></i>'}
                            <span class="queue-card-plate">${this.escapeHtml(ord.plate_number || 'N/A')}</span>
                        </div>
                        <div class="queue-pos-wrap">
                            ${positionBadgeHtml}
                        </div>
                    </div>

                    <!-- Row 2: Customer Name, Status & Financials -->
                    <div class="queue-card-body-row">
                        <div class="queue-card-cust-info">
                            <div class="queue-customer-name" title="${this.escapeHtml(ord.customer_name || 'Walk-in')}">${this.formatCustomerName(ord.customer_name)}</div>
                            <div class="queue-order-sub">
                                <span>#${this.escapeHtml(ord.order_number)}</span>
                                ${!isAtFinishingPad ? `&bull; <span class="queue-badge ${badgeClass}" style="padding: 1px 5px !important; font-size: 0.68rem !important;"><i class="fa-solid ${badgeIcon}"></i> <span>${statusText}</span></span>` : ''}
                                ${pendingBadgeHtml}
                                ${receiptPendingBadge}
                            </div>
                        </div>
                        <div class="queue-card-fin-info">
                            <div class="queue-amount-usd">$${totalNum.toFixed(2)}</div>
                            <span class="queue-payment-pill ${isPaidStatus ? 'is-paid' : 'is-unpaid'}">
                                <i class="fa-solid ${isPaidStatus ? 'fa-circle-check' : 'fa-circle-exclamation'}"></i>
                                <span>${isPaidStatus ? (I18nManager.t('statusPaid') || 'Paid') : (I18nManager.t('statusUnpaid') || 'Unpaid')}</span>
                            </span>
                        </div>
                    </div>

                    <!-- Row 3: Selected Services (Compact) -->
                    <div class="queue-card-services-row">
                        ${servicesChipsHtml}
                    </div>

                    <!-- Row 4: Action Buttons (Bottom Bar) -->
                    <div class="queue-card-footer">
                        <div class="queue-card-primary-action">
                            ${nextActionBtn}
                            ${(!isCancelled && isUnpaid && status !== 'finished') ? `
                                <button type="button" class="btn btn-sm btn-queue-pay ${isReadyToPay ? 'is-ready-to-pay' : ''}" data-action="pay-order" data-order-number="${this.escapeHtml(ord.order_number)}">
                                    <i class="fa-solid fa-dollar-sign"></i> <span>${I18nManager.t('payOrder') || (isReadyToPay ? 'Pay / Checkout' : 'Pay Order')}</span>
                                </button>
                            ` : ''}
                        </div>
                        <div class="queue-card-icon-actions">
                            ${(!isCancelled && !isCashier) ? `
                                <button type="button" class="btn btn-icon-round text-danger" data-action="cancel-order" data-order-number="${this.escapeHtml(ord.order_number)}" title="${I18nManager.t('cancelBtn') || 'Cancel'}">
                                    <i class="fa-solid fa-ban"></i>
                                </button>
                            ` : ''}
                            <button type="button" class="btn btn-icon-round" data-action="reprint-receipt" data-order-number="${this.escapeHtml(ord.order_number)}" title="Reprint Receipt">
                                <i class="fa-solid fa-print"></i>
                            </button>
                            <button type="button" class="btn btn-icon-round" data-action="print-ticket" data-order-number="${this.escapeHtml(ord.order_number)}" title="Print Washer Ticket">
                                <i class="fa-solid fa-ticket"></i>
                            </button>
                        </div>
                    </div>
                </div>
            `;
        });

        if (viewMode === 'list') {
            grid.innerHTML = `
                <div class="queue-table-card-container">
                    <div class="queue-list-table-responsive" style="overflow-x: auto;">
                        <table class="queue-list-table">
                            <thead>
                                <tr>
                                    <th class="col-pos">${I18nManager.t('queueColPosition') || 'Queue #'}</th>
                                    <th class="col-plate">${I18nManager.t('queueColPlate') || 'Vehicle Plate'}</th>
                                    <th class="col-info">${I18nManager.t('queueColCustomer') || 'Customer & Order'}</th>
                                    <th class="col-services">${I18nManager.t('queueColServices') || 'Services'}</th>
                                    <th class="col-status">${I18nManager.t('queueColStatus') || 'Status / Bay'}</th>
                                    <th class="col-financial" style="text-align: right;">${I18nManager.t('queueColFinancial') || 'Payment'}</th>
                                    <th class="col-actions" style="text-align: right;">${I18nManager.t('queueColActions') || 'Actions'}</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${listRowsHtml}
                            </tbody>
                        </table>
                    </div>
                </div>
            `;
        } else {
            grid.innerHTML = gridCardsHtml;
        }

        // Event delegation for queue card / table action buttons
        grid.onclick = (e) => {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;
            const action = btn.getAttribute('data-action');
            const num = btn.getAttribute('data-order-number');
            const ord = this.currentQueueOrdersMap[num];

            if (action === 'customer-arrived') {
                const oId = parseInt(btn.getAttribute('data-order-id')) || (ord?.id || 0);
                const plate = btn.getAttribute('data-plate') || ord?.plate_number || '';
                this.handleCustomerArrived(oId, plate);
            } else if (action === 'pass-qc') {
                const oId = parseInt(btn.getAttribute('data-order-id')) || (ord?.id || 0);
                const plate = btn.getAttribute('data-plate') || ord?.plate_number || '';
                this.handlePassQc(oId, plate);
            } else if (action === 'assign-bay-modal') {
                const oId = parseInt(btn.getAttribute('data-order-id')) || (ord?.id || 0);
                const plate = btn.getAttribute('data-plate') || ord?.plate_number || '';
                this.openChooseBayModal(oId, plate);
            } else if (action === 'start-job') {
                this.updateJobStatus(num, 'washing');
            } else if (action === 'supervisor-wash-step') {
                const bayId = parseInt(btn.dataset.bayId || '0', 10);
                const orderId = parseInt(btn.dataset.orderId || String(ord?.id || 0), 10);
                this.handleSupervisorWasherAction(
                    btn.dataset.supervisorAction || 'advance', bayId, orderId, 'advance', btn
                );
            } else if (action === 'complete-pickup') {
                const plate = btn.getAttribute('data-plate') || ord?.plate_number || '';
                this.handleCompletePickup(num, plate);
            } else if (action === 'pay-order' && ord) {
                this.openPayOrderModal(ord);
            } else if (action === 'change-crew' && ord) {
                this.openChangeCrewModal(ord.id || 0, ord.order_number, ord.plate_number, ord.washer_ids || '', ord.mechanic_ids || '');
            } else if (action === 'cancel-order' && ord) {
                this.openCancelOrderModal(ord.id || 0, ord.order_number, ord.plate_number);
            } else if (action === 'reprint-receipt') {
                this.reprintReceipt(num);
            } else if (action === 'print-ticket') {
                this.printWasherTicket(num);
            }
        };

        this.setupQueueDragAndDrop();
    }

    // Requirement 7: Offline status changes saved in queue, sent when connection returns, not overwritten
    static async updateJobStatus(orderNumber, newStatus) {
        let synced = false;
        if (this.isOnline) {
            try {
                const res = await PosApi.syncOrderStatus(0, orderNumber, newStatus);
                if (res && res.success) {
                    synced = true;
                    PosStorage.removeOfflineStatusChange(orderNumber);
                }
            } catch (e) {
                console.warn('Could not sync status to back office immediately, saving offline', e);
            }
        }

        if (!synced) {
            PosStorage.addOfflineStatusChange({ orderNumber, status: newStatus });
        }

        // Update local copy
        const orders = PosStorage.getSyncedOrders() || [];
        const target = orders.find(o => o.order_number === orderNumber);
        if (target) {
            target.status = newStatus;
            PosStorage.addSyncedOrder(target);
        }

        await this.renderJobQueue();
    }

    static async reprintReceipt(orderNumber) {
        const orders = PosStorage.getSyncedOrders() || [];
        let target = orders.find(o => o.order_number === orderNumber);
        if (!target && this.currentTodayOrdersList) {
            target = this.currentTodayOrdersList.find(o => o.order_number === orderNumber);
        }
        if (!target && this.lastCompletedOrder && this.lastCompletedOrder.order_number === orderNumber) {
            target = this.lastCompletedOrder;
        }
        if (!target && this.lastCreatedOrderRecord && this.lastCreatedOrderRecord.order_number === orderNumber) {
            target = this.lastCreatedOrderRecord;
        }

        // Requirement 13: If order is not saved locally, fetch it from the back office
        if (!target) {
            try {
                const res = await PosApi.getOrder(orderNumber);
                if (res && res.success && res.order) {
                    target = res.order;
                    PosStorage.addSyncedOrder(target);
                }
            } catch (e) {
                console.warn('Could not fetch order from server for reprint:', e);
            }
        }

        if (target) {
            this.currentReceiptOrder = target;
            this.renderReceipt(target);
            document.getElementById('modalReceipt')?.classList.add('open');

            const cfg = PosConfig.get();
            if (cfg.printerDirectEnabled) {
                await this.executeSilentPrint(target);
            }
        } else {
            alert(`Order #${orderNumber} not found.`);
        }
    }

    // ========================================================
    // PAY UNPAID ORDER MODAL (Requirement 4)
    // ========================================================
    static currentPayingOrder = null;
    static payingMethod = 'cash';

    static openPayOrderModal(order) {
        this.currentPayingOrder = order;
        this.payingMethod = 'cash';

        document.getElementById('payOrderHiddenId').value = order.id || 0;
        document.getElementById('payOrderHiddenNum').value = order.order_number || '';
        document.getElementById('payOrderModalPlate').textContent = order.plate_number || '--';
        document.getElementById('payOrderModalNum').textContent = `#${order.order_number || ''}`;

        const subtotal = parseFloat(order.subtotal_usd || order.total_usd || 0);
        document.getElementById('payOrderModalSubtotal').textContent = `$${subtotal.toFixed(2)}`;

        const discountInput = document.getElementById('payOrderModalDiscount');
        discountInput.value = parseFloat(order.discount_usd || 0).toFixed(2);

        // Reset inputs
        const tenderInput = document.getElementById('payOrderModalTendered');
        if (tenderInput) tenderInput.value = '';
        const refInput = document.getElementById('payOrderModalRef');
        if (refInput) refInput.value = '';

        // Check bank account availability (Requirement 1)
        const settings = this.getSettings();
        const hasBank = !!((settings.aba_account_num && settings.aba_account_num.trim()) || (settings.aba_account_name && settings.aba_account_name.trim()));
        const btnAba = document.getElementById('btnPayModalAba');
        const btnKhqr = document.getElementById('btnPayModalKhqr');
        const noBankNotice = document.getElementById('payOrderNoBankNotice');

        if (btnAba) btnAba.style.display = hasBank ? '' : 'none';
        if (btnKhqr) btnKhqr.style.display = hasBank ? '' : 'none';
        if (noBankNotice) noBankNotice.style.display = hasBank ? 'none' : 'flex';

        // Reset payment method buttons
        document.querySelectorAll('.pay-modal-method-btn').forEach(b => b.classList.remove('active'));
        document.getElementById('btnPayModalCash')?.classList.add('active');
        const cashRow = document.getElementById('payModalCashRow');
        const refRow = document.getElementById('payModalRefRow');
        const abaBox = document.getElementById('payModalAbaBox');
        const khqrBox = document.getElementById('payModalKhqrBox');

        if (cashRow) cashRow.style.display = 'block';
        if (refRow) refRow.style.display = 'none';
        if (abaBox) abaBox.style.display = 'none';
        if (khqrBox) khqrBox.style.display = 'none';

        I18nManager.applyToDOM();
        this.updatePayOrderCalculations();
        document.getElementById('modalPayOrder')?.classList.add('open');
    }

    static updatePayOrderCalculations() {
        if (!this.currentPayingOrder) return;
        const subtotal = parseFloat(this.currentPayingOrder.subtotal_usd || this.currentPayingOrder.total_usd || 0);
        const discount = Math.max(0, parseFloat(document.getElementById('payOrderModalDiscount')?.value || 0));
        const finalTotalUsd = Math.max(0, subtotal - discount);
        const rate = this.getExchangeRate();

        document.getElementById('payOrderModalFinalUsd').textContent = `$${finalTotalUsd.toFixed(2)}`;
        document.getElementById('payOrderModalFinalKhr').textContent = `${Math.round(finalTotalUsd * rate).toLocaleString()} ៛`;

        const tendered = parseFloat(document.getElementById('payOrderModalTendered')?.value) || finalTotalUsd;
        const change = Math.max(0, tendered - finalTotalUsd);
        document.getElementById('payOrderModalChange').textContent = `$${change.toFixed(2)}`;
    }

    static async handleConfirmPayOrderSubmit() {
        if (!this.currentPayingOrder) return;
        const btn = document.getElementById('btnConfirmPayOrderSubmit');
        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Processing...`;

        const orderId = parseInt(document.getElementById('payOrderHiddenId').value) || 0;
        const orderNumber = document.getElementById('payOrderHiddenNum').value;
        const subtotal = parseFloat(this.currentPayingOrder.subtotal_usd || this.currentPayingOrder.total_usd || 0);
        // Requirement 4: Cap discounts
        const rawDiscount = parseFloat(document.getElementById('payOrderModalDiscount').value || 0);
        const discount = Math.min(subtotal, Math.max(0, isNaN(rawDiscount) ? 0 : rawDiscount));
        const finalTotal = Math.max(0, subtotal - discount);

        // Requirement 4: Cash validation
        let tendered = finalTotal;
        let change = 0;
        if (this.payingMethod === 'cash') {
            const rawTendered = document.getElementById('payOrderModalTendered').value.trim();
            if (rawTendered === '' || isNaN(parseFloat(rawTendered))) {
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> Confirm Payment`;
                alert(I18nManager.t('cashTenderEmpty') || 'Please enter cash amount tendered');
                document.getElementById('payOrderModalTendered').focus();
                return;
            }
            tendered = parseFloat(rawTendered);
            if (tendered < (finalTotal - 0.009)) {
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> Confirm Payment`;
                alert(I18nManager.t('cashTenderInsufficient') || 'Cash tendered is less than the total order amount');
                document.getElementById('payOrderModalTendered').focus();
                return;
            }
            change = Math.max(0, tendered - finalTotal);
        }
        const ref = (this.payingMethod !== 'cash') ? document.getElementById('payOrderModalRef').value.trim() : '';

        try {
            const res = await PosApi.syncOrderStatus(orderId, orderNumber, 'paid', this.payingMethod, {
                discount_usd: discount,
                amount_tendered_usd: tendered,
                change_usd: change,
                payment_ref: ref
            });

            if (res.success) {
                document.getElementById('modalPayOrder')?.classList.remove('open');
                alert(`Order #${orderNumber} marked as Paid!`);

                // Update local order storage
                const orders = PosStorage.getSyncedOrders();
                let target = orders.find(o => o.order_number === orderNumber);
                if (!target) {
                    target = { ...this.currentPayingOrder };
                }
                // Preserve operational status if vehicle is still waiting to enter service or washing
                if (target.status === 'finished') {
                    target.status = 'paid';
                } else if (target.status === 'washing') {
                    target.status = 'washing';
                } else {
                    target.status = 'waiting';
                }
                target.payment_status = 'paid';
                target.is_paid = 1;
                target.receipt_issued_at = new Date().toISOString().replace('T', ' ').substring(0, 19);
                target.discount_usd = discount;
                target.total_usd = finalTotal;
                target.total_khr = Math.round(finalTotal * this.getExchangeRate());
                target.payment_method = this.payingMethod;
                target.amount_tendered_usd = tendered;
                target.change_usd = change;
                target.payment_ref = ref;
                PosStorage.addSyncedOrder(target);

                this.currentReceiptOrder = target;
                this.renderReceipt(target);

                // Acknowledge electronic receipt receipt to backend
                this.sendReceiptAcknowledgement(orderId, orderNumber);

                const cfg = PosConfig.get();
                if (cfg.printerDirectEnabled) {
                    this.executeSilentPrint(target);
                } else {
                    document.getElementById('modalReceipt')?.classList.add('open');
                }

                await this.fetchBaysAndQueue(true);
                await this.renderJobQueue();
                await this.renderDailyClose();
            } else {
                const errMsg = res.message || res.error || 'Payment failed';
                const isClosed = res.error === 'DAY_CLOSED' || errMsg.toLowerCase().includes('closed');
                this.showSaleBlockedNotice(errMsg, isClosed);
                return;
            }
        } catch (err) {
            const errMsg = err.data?.message || err.message || 'Payment not allowed';
            const isClosed = err.code === 'DAY_CLOSED' || err.data?.error === 'DAY_CLOSED' || errMsg.toLowerCase().includes('closed');
            this.showSaleBlockedNotice(errMsg, isClosed);
            return;
        } finally {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-check"></i> <span>បញ្ចប់ការទូទាត់ (Confirm Payment)</span>`;
        }
    }

    // ========================================================
    // CANCEL ORDER MODAL (Requirement: cancel and restore stock)
    // ========================================================
    static targetCancelOrder = null;

    static openCancelOrderModal(orderId, orderNumber, plate, isPaid = false) {
        // Requirement 8: Offline block
        if (!this.isOnline || !navigator.onLine) {
            this.showAppAlert('Offline voids and refunds are strictly prohibited. Please record this in the paper logbook signed by the Manager.', 'warning', 'Offline - Use Manual Mode');
            return;
        }

        this.targetCancelOrder = { id: orderId, order_number: orderNumber, plate, isPaid };
        const prompt = document.getElementById('cancelOrderPromptText');
        if (prompt) {
            prompt.textContent = `តើអ្នកពិតជាចង់បោះបង់ការកុម្ម៉ង់ #${orderNumber} (${plate}) មែនទេ?`;
        }
        const reasonSelect = document.getElementById('cancelReasonSelect');
        if (reasonSelect) reasonSelect.value = '';
        const noteWrap = document.getElementById('cancelReasonNoteWrap');
        if (noteWrap) noteWrap.style.display = 'none';
        const noteInput = document.getElementById('cancelReasonNoteInput');
        if (noteInput) noteInput.value = '';
        document.getElementById('modalCancelOrder')?.classList.add('open');
    }

    static async handleConfirmCancelOrder() {
        if (!this.targetCancelOrder) return;
        const btn = document.getElementById('btnConfirmCancelOrder');

        const reasonSelect = document.getElementById('cancelReasonSelect');
        const reasonCode = reasonSelect ? reasonSelect.value : '';
        if (!reasonCode) {
            alert(I18nManager.t('cancelReasonSelectRequired') || 'Please select a cancellation reason.');
            reasonSelect?.focus();
            return;
        }

        const note = document.getElementById('cancelReasonNoteInput')?.value.trim() || '';
        if (reasonCode === 'other' && (!note || note.length < 3)) {
            alert(I18nManager.t('cancelReasonOtherNoteRequired') || 'A typed explanation note is required when choosing Other.');
            document.getElementById('cancelReasonNoteInput')?.focus();
            return;
        }

        const selectedOptionText = reasonSelect.options[reasonSelect.selectedIndex]?.text || reasonCode;
        const fullReason = (reasonCode === 'other') ? `Other: ${note}` : (note ? `${selectedOptionText} (${note})` : selectedOptionText);

        // Physical Manager PIN authorization on screen
        document.getElementById('modalCancelOrder')?.classList.remove('open');
        this.requestManagerPin(
            "Manager Void Authorization",
            `Enter Manager PIN to authorize voiding order #${this.targetCancelOrder.order_number}`,
            async (mgr) => {
                try {
                    const res = await PosApi.cancelOrder(
                        this.targetCancelOrder.id,
                        this.targetCancelOrder.order_number,
                        fullReason,
                        mgr.username,
                        mgr.pin,
                        reasonCode,
                        note
                    );
                    if (res && res.success) {
                        const successMsg = I18nManager.t('orderCancelledSuccess') || `Order #${this.targetCancelOrder.order_number} cancelled and product stock returned!`;
                        alert(successMsg);
                        await this.refreshCatalogSilently(false);
                        await this.renderJobQueue();
                        await this.renderTodayOrders();
                        await this.renderDailyClose();
                    } else {
                        alert(res?.message || res?.error || 'Cancellation failed');
                    }
                } catch (err) {
                    alert(err.data?.message || err.data?.error || err.message || 'Cancellation failed');
                }
            }
        );
    }

    // ========================================================
    // CHANGE CREW MODAL (Requirement: re-assign crew)
    // ========================================================
    // Staff assignment disabled: orders belong to bays
    static openChangeCrewModal() {
        return;
    }

    static async handleSaveChangeCrew() {
        return;
    }

    // ========================================================
    // OIL DUE SOON REMINDERS (Requirement 15, 16, 17)
    // ========================================================
    static currentOilFilter = 'all';

    static async renderOilReminders() {
        const tbody = document.getElementById('oilRemindersTableBody');
        if (!tbody) return;

        const errBanner = document.getElementById('oilErrorBanner');
        const offBanner = document.getElementById('oilOfflineBanner');
        if (errBanner) errBanner.style.display = 'none';
        if (offBanner) offBanner.style.display = 'none';

        tbody.innerHTML = `<tr><td colspan="9" style="text-align: center; padding: 2rem; color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> Loading oil reminders...</td></tr>`;

        const search = document.getElementById('oilSearchInput')?.value?.trim() || '';
        const filter = this.currentOilFilter || 'all';

        let reminders = [];
        try {
            const res = await PosApi.getOilReminders(filter, search);
            if (res && res.success && Array.isArray(res.reminders)) {
                reminders = res.reminders;
                PosStorage.setOilRemindersCache(reminders, res.synced_at || new Date().toISOString());
                const updatedEl = document.getElementById('oilLastUpdatedText');
                if (updatedEl) {
                    const timeStr = (res.synced_at || new Date().toISOString()).substring(11, 16);
                    updatedEl.innerHTML = `<span data-i18n="oilLastUpdated">${I18nManager.t('oilLastUpdated') || 'Updated:'}</span> ${timeStr}`;
                }
            } else {
                throw new Error(res?.message || 'Failed to fetch oil reminders');
            }
        } catch (err) {
            console.warn('Oil reminders fetch failed, using cache', err);
            const cache = PosStorage.getOilRemindersCache();
            reminders = cache.reminders || [];
            if (offBanner) offBanner.style.display = 'flex';
            const updatedEl = document.getElementById('oilLastUpdatedText');
            if (updatedEl && cache.updatedAt) {
                updatedEl.innerHTML = `<span data-i18n="oilLastUpdated">${I18nManager.t('oilLastUpdated') || 'Updated:'}</span> ${cache.updatedAt.substring(11, 16)}`;
            }
        }

        if (reminders.length === 0) {
            const noRemMsg = I18nManager.t('noOilDue') || 'No vehicles currently due or overdue for oil change.';
            tbody.innerHTML = `<tr><td colspan="9" style="text-align: center; padding: 2rem; color: var(--text-muted);">${noRemMsg}</td></tr>`;
            return;
        }

        let html = '';
        reminders.forEach(r => {
            const isOverdue = r.reminder_status === 'overdue' || (r.days_remaining !== null && r.days_remaining < 0);
            const days = Math.abs(r.days_remaining || 0);
            const badge = isOverdue
                ? `<span class="status-badge overdue"><i class="fa-solid fa-triangle-exclamation"></i> ${I18nManager.t('oilFilterOverdue') || 'OVERDUE'} (${days}d)</span>`
                : `<span class="status-badge duesoon"><i class="fa-solid fa-clock"></i> ${I18nManager.t('oilFilterDueSoon') || 'DUE SOON'} (${days}d)</span>`;

            const phoneLink = r.customer_phone
                ? `<a href="tel:${this.escapeHtml(r.customer_phone)}" style="color: var(--primary); font-weight: 600; text-decoration: none; display: inline-flex; align-items: center; gap: 0.35rem;"><i class="fa-solid fa-phone" style="font-size: 0.75rem;"></i> ${this.escapeHtml(r.customer_phone)}</a>`
                : '<span style="color: var(--text-muted);">-</span>';

            const lastMileageStr = r.last_mileage ? Number(r.last_mileage).toLocaleString() + ' km' : '-';
            const nextMileageStr = r.next_oil_mileage ? Number(r.next_oil_mileage).toLocaleString() + ' km' : '-';
            const contactedInfo = r.last_contacted_at ? `<div style="font-size: 0.72rem; color: #059669; margin-top: 2px;"><i class="fa-solid fa-circle-check"></i> ${this.escapeHtml(r.last_contacted_at.substring(5, 16))}</div>` : '';

            html += `
                <tr>
                    <td><span class="plate-pill">${this.escapeHtml(r.plate_number)}</span></td>
                    <td style="font-weight: 700; color: var(--text-main);">${this.escapeHtml(r.customer_name || 'Valued Customer')}${contactedInfo}</td>
                    <td>${phoneLink}</td>
                    <td style="color: var(--text-muted); font-weight: 500;">${this.escapeHtml(r.make_model || 'Engine Oil Service')}</td>
                    <td style="font-weight: 600;">${lastMileageStr}</td>
                    <td style="font-weight: 700; color: var(--primary);">${nextMileageStr}</td>
                    <td style="font-weight: 700; color: var(--text-main);">${this.escapeHtml(r.next_oil_date || '-')}</td>
                    <td>${badge}</td>
                    <td style="text-align: right;">
                        <div class="action-btn-group" style="justify-content: flex-end;">
                            <button type="button" class="btn btn-outline btn-sm" data-oil-action="contacted" data-vehicle-id="${r.vehicle_id}" title="Mark as Contacted">
                                <i class="fa-solid fa-headset"></i> <span data-i18n="oilActionContacted">${I18nManager.t('oilActionContacted') || 'Contacted'}</span>
                            </button>
                            <button type="button" class="btn btn-outline btn-sm" data-oil-action="snooze-7" data-vehicle-id="${r.vehicle_id}" title="Snooze 7 Days">
                                <i class="fa-solid fa-bell-slash"></i> 7d
                            </button>
                            <button type="button" class="btn btn-outline btn-sm" data-oil-action="snooze-30" data-vehicle-id="${r.vehicle_id}" title="Snooze 30 Days">
                                <i class="fa-solid fa-bell-slash"></i> 30d
                            </button>
                            <button type="button" class="btn btn-primary btn-sm" data-oil-action="create-order" data-plate="${this.escapeHtml(r.plate_number)}" data-name="${this.escapeHtml(r.customer_name)}" data-phone="${this.escapeHtml(r.customer_phone)}" data-vtype="${this.escapeHtml(r.vehicle_type)}" data-cust-id="${r.customer_id || ''}" data-veh-id="${r.vehicle_id}" title="Create Order in Register">
                                <i class="fa-solid fa-plus"></i> <span data-i18n="oilActionCreateOrder">${I18nManager.t('oilActionCreateOrder') || 'Order'}</span>
                            </button>
                        </div>
                    </td>
                </tr>
            `;
        });
        tbody.innerHTML = html;

        tbody.onclick = async (e) => {
            const btn = e.target.closest('[data-oil-action]');
            if (!btn) return;
            const action = btn.getAttribute('data-oil-action');
            const vehId = parseInt(btn.getAttribute('data-vehicle-id') || 0);

            if (action === 'contacted') {
                btn.disabled = true;
                try {
                    await PosApi.updateOilContact(vehId, 'contacted', 'Customer contacted by staff');
                    this.showToastNotice(I18nManager.t('oilContactedSuccess') || 'Contact recorded successfully', 'success');
                    await this.renderOilReminders();
                } catch (err) {
                    alert(err.message);
                    btn.disabled = false;
                }
            } else if (action === 'snooze-7') {
                btn.disabled = true;
                try {
                    await PosApi.updateOilContact(vehId, 'snooze_7', 'Snoozed 7 days');
                    this.showToastNotice(I18nManager.t('oilSnoozedSuccess') || 'Reminder snoozed 7 days', 'success');
                    await this.renderOilReminders();
                } catch (err) {
                    alert(err.message);
                    btn.disabled = false;
                }
            } else if (action === 'snooze-30') {
                btn.disabled = true;
                try {
                    await PosApi.updateOilContact(vehId, 'snooze_30', 'Snoozed 30 days');
                    this.showToastNotice(I18nManager.t('oilSnoozedSuccess') || 'Reminder snoozed 30 days', 'success');
                    await this.renderOilReminders();
                } catch (err) {
                    alert(err.message);
                    btn.disabled = false;
                }
            } else if (action === 'create-order') {
                const plate = btn.getAttribute('data-plate');
                const name = btn.getAttribute('data-name');
                const phone = btn.getAttribute('data-phone');
                const vtype = btn.getAttribute('data-vtype') || 'small_car';
                const custId = parseInt(btn.getAttribute('data-cust-id')) || null;
                const vehId = parseInt(btn.getAttribute('data-veh-id')) || null;

                this.switchView('pos');
                this.selectCustomer(plate, name, phone, vtype, custId, vehId);
            }
        };
    }

    // ========================================================
    // DAILY CLOSE & SHIFT REPORT (Requirements 18, 19, 20, 21)
    // ========================================================
    static async renderDailyClose() {
        const rate = this.getExchangeRate();
        const dateInput = document.getElementById('closeDateFilter');
        const todayStr = new Date().toISOString().substring(0, 10);
        if (dateInput && !dateInput.value) {
            dateInput.value = todayStr;
        }
        const selectedDate = dateInput ? dateInput.value : todayStr;

        const deviceSelect = document.getElementById('closeDeviceFilter');
        const selectedDeviceId = deviceSelect ? parseInt(deviceSelect.value || 0) : 0;

        const offlineBanner = document.getElementById('closeOfflineBanner');
        const statusBanner = document.getElementById('closeStatusBanner');
        const statusText = document.getElementById('closeStatusBannerText');
        const btnReopen = document.getElementById('btnReopenDay');
        const btnCloseSubmit = document.getElementById('btnCloseDaySubmit');

        let report = null;
        let isOffline = false;

        try {
            const res = await PosApi.getDailyReport(selectedDate, selectedDeviceId);
            if (res && res.success) {
                report = res;
                this.currentDailyReportData = res;
                PosStorage.setDailyCloseStatus(selectedDate, res.close_record || null);

                if (deviceSelect && deviceSelect.options.length <= 1 && Array.isArray(res.devices)) {
                    deviceSelect.innerHTML = `<option value="0">${I18nManager.t('allDevices') || 'All Devices'}</option>`;
                    res.devices.forEach(d => {
                        const opt = document.createElement('option');
                        opt.value = d.id;
                        opt.textContent = `${d.device_name} (${d.location || 'POS'})`;
                        if (d.id === res.device_id) opt.selected = true;
                        deviceSelect.appendChild(opt);
                    });
                }
            } else {
                throw new Error(res?.message || 'Failed to fetch daily report');
            }
        } catch (err) {
            console.warn('Daily report fetch failed, using local orders fallback', err);
            isOffline = true;
            if (offlineBanner) offlineBanner.style.display = 'flex';

            // Requirement 19: Offline only use local orders from selected date
            const allOrders = PosStorage.getSyncedOrders() || [];
            const dateOrders = allOrders.filter(o => (o.created_at || '').startsWith(selectedDate) || (o.paid_at || '').startsWith(selectedDate));

            let cashSales = 0, abaSales = 0, khqrSales = 0, totalSales = 0, discountTotal = 0;
            let paidCount = 0, unpaidCount = 0, cancelledCount = 0, unpaidSales = 0, cancelledSales = 0;

            dateOrders.forEach(o => {
                const isCancelled = o.status === 'cancelled';
                const isPaid = (o.status === 'paid' || o.payment_status === 'paid') && !isCancelled;
                const amt = parseFloat(o.total_usd || 0);
                const m = (o.payment_method || 'cash').toLowerCase();

                if (isCancelled) {
                    cancelledCount++;
                    cancelledSales += amt;
                } else if (isPaid) {
                    paidCount++;
                    totalSales += amt;
                    if (m === 'cash') cashSales += amt;
                    else if (m === 'aba') abaSales += amt;
                    else if (m === 'khqr') khqrSales += amt;
                } else {
                    unpaidCount++;
                    unpaidSales += amt;
                }
                if (!isCancelled) {
                    discountTotal += parseFloat(o.discount_usd || 0);
                }
            });

            report = {
                success: true,
                is_offline: true,
                report_date: selectedDate,
                total_sales_usd: totalSales,
                total_sales_khr: Math.round(totalSales * rate),
                cash_sales_usd: cashSales,
                cash_sales_khr: Math.round(cashSales * rate),
                aba_sales_usd: abaSales,
                aba_sales_khr: Math.round(abaSales * rate),
                khqr_sales_usd: khqrSales,
                khqr_sales_khr: Math.round(khqrSales * rate),
                expenses_usd: 0,
                expected_cash_usd: cashSales,
                expected_cash_khr: Math.round(cashSales * rate),
                discount_total_usd: discountTotal,
                total_orders: dateOrders.length,
                cancelled_orders: cancelledCount,
                cancelled_sales_usd: cancelledSales,
                paid_orders: paidCount,
                unpaid_orders: unpaidCount,
                unpaid_sales_usd: unpaidSales,
                orders: dateOrders,
                is_closed: !!PosStorage.getDailyCloseStatus(selectedDate),
                close_record: PosStorage.getDailyCloseStatus(selectedDate)
            };
            this.currentDailyReportData = report;
        }

        if (!isOffline && offlineBanner) {
            offlineBanner.style.display = 'none';
        }

        // Render KPI metrics (Requirements 2 & 18: Blind Cashiering for cashier, full breakdown for manager/owner)
        const totalSales = parseFloat(report.total_sales_usd || 0);
        const cashTotal = parseFloat(report.cash_sales_usd || 0);
        const abaTotal = parseFloat(report.aba_sales_usd || 0);
        const khqrTotal = parseFloat(report.khqr_sales_usd || 0);
        const cancelledCount = parseInt(report.cancelled_orders || 0);
        const unpaidCount = parseInt(report.unpaid_orders !== undefined ? report.unpaid_orders : (report.unpaid_orders_count || 0));
        const expectedCash = parseFloat(report.expected_cash_usd !== undefined ? report.expected_cash_usd : cashTotal);

        const isCashier = (this.currentUser?.role || '').toLowerCase() === 'cashier';
        const kpiGrid = document.querySelector('#viewClose .view-kpi-grid');
        let blindNotice = document.getElementById('closeBlindNoticeBanner');

        if (isCashier) {
            // Requirement 2: Blind Cashiering - hide running totals & sales breakdown
            if (kpiGrid) kpiGrid.style.display = 'none';
            if (!blindNotice && kpiGrid) {
                blindNotice = document.createElement('div');
                blindNotice.id = 'closeBlindNoticeBanner';
                blindNotice.className = 'blind-notice-banner';
                blindNotice.innerHTML = `<i class="fa-solid fa-eye-slash" style="color: var(--primary); font-size: 1.3rem;"></i> <div><strong>Blind Cashiering Active (ការរាប់សាច់ប្រាក់ដោយមិនបង្ហាញតួលេខ)</strong><br><span style="font-size: 0.82rem;">Running sales totals, payment breakdowns, and expected drawer totals are restricted to Manager and Owner logins. Please enter your actual counted cash below.</span></div>`;
                kpiGrid.parentNode.insertBefore(blindNotice, kpiGrid);
            }
            if (blindNotice) blindNotice.style.display = 'flex';

            if (document.getElementById('drawerExpectedCashUsd')) {
                document.getElementById('drawerExpectedCashUsd').textContent = '*** BLIND ***';
                document.getElementById('drawerExpectedCashKhr').textContent = '*** BLIND ***';
            }
            if (document.getElementById('drawerDiffUsd')) {
                document.getElementById('drawerDiffUsd').textContent = '*** BLIND ***';
                document.getElementById('drawerDiffKhr').textContent = '*** BLIND ***';
            }
            const statusBadge = document.getElementById('drawerStatusBadge');
            if (statusBadge) statusBadge.style.display = 'none';

            this.currentExpectedCashUsd = 0;
        } else {
            // Manager / Owner logins see all metrics
            if (blindNotice) blindNotice.style.display = 'none';
            if (kpiGrid) kpiGrid.style.display = 'grid';

            document.getElementById('closeTotalSalesUsd').textContent = `$${totalSales.toFixed(2)}`;
            document.getElementById('closeTotalSalesKhr').textContent = `${Math.round(totalSales * rate).toLocaleString()} ៛`;
            document.getElementById('closeCashUsd').textContent = `$${cashTotal.toFixed(2)}`;
            document.getElementById('closeCashKhr').textContent = `${Math.round(cashTotal * rate).toLocaleString()} ៛`;
            document.getElementById('closeAbaUsd').textContent = `$${abaTotal.toFixed(2)}`;
            document.getElementById('closeAbaKhr').textContent = `${Math.round(abaTotal * rate).toLocaleString()} ៛`;
            document.getElementById('closeKhqrUsd').textContent = `$${khqrTotal.toFixed(2)}`;
            document.getElementById('closeKhqrKhr').textContent = `${Math.round(khqrTotal * rate).toLocaleString()} ៛`;

            if (document.getElementById('closeCancelledCount')) {
                document.getElementById('closeCancelledCount').textContent = cancelledCount;
            }
            if (document.getElementById('closeCancelledUsd')) {
                const canUsd = parseFloat(report.cancelled_sales_usd || 0);
                document.getElementById('closeCancelledUsd').textContent = `$${canUsd.toFixed(2)}`;
            }
            if (document.getElementById('closeUnpaidCount')) {
                document.getElementById('closeUnpaidCount').textContent = unpaidCount;
            }
            if (document.getElementById('closeUnpaidUsd')) {
                const unpUsd = parseFloat(report.unpaid_sales_usd || 0);
                document.getElementById('closeUnpaidUsd').textContent = `$${unpUsd.toFixed(2)}`;
            }
            if (document.getElementById('drawerExpectedCashUsd')) {
                document.getElementById('drawerExpectedCashUsd').textContent = `$${expectedCash.toFixed(2)}`;
                document.getElementById('drawerExpectedCashKhr').textContent = `${Math.round(expectedCash * rate).toLocaleString()} ៛`;
            }
            const statusBadge = document.getElementById('drawerStatusBadge');
            if (statusBadge) statusBadge.style.display = 'inline-block';

            this.currentExpectedCashUsd = expectedCash;
            this.calculateDrawerVariance();
        }

        // Requirement 20: Real Close Day enforcement
        const userRole = (this.currentUser?.role || '').toLowerCase();
        if (report.is_closed) {
            this.isDayClosed = true;
            if (statusBanner) {
                statusBanner.style.display = 'flex';
                const rec = report.close_record || {};
                const closedBy = rec.closed_by_name || 'Staff';
                const closedAt = (rec.closed_at || '').substring(11, 16);
                if (statusText) {
                    statusText.innerHTML = `<i class="fa-solid fa-lock"></i> ${I18nManager.t('dayAlreadyClosed') || 'Day is closed'} (${closedBy} @ ${closedAt}). ${I18nManager.t('salesBlockedDayClosed') || 'New sales are blocked.'}`;
                }
            }
            if (btnReopen) {
                btnReopen.style.display = (userRole === 'owner' || userRole === 'manager') ? 'inline-flex' : 'none';
            }
            if (btnCloseSubmit) {
                btnCloseSubmit.disabled = true;
                btnCloseSubmit.style.opacity = '0.6';
            }
        } else {
            this.isDayClosed = false;
            if (statusBanner) statusBanner.style.display = 'none';
            if (btnReopen) btnReopen.style.display = 'none';
            if (btnCloseSubmit) {
                btnCloseSubmit.disabled = false;
                btnCloseSubmit.style.opacity = '1';
            }
        }

        // Requirement 21: Shift orders list with pagination (not only 50)
        this.renderShiftOrdersTable(report.orders || []);
    }

    static renderShiftOrdersTable(allOrders) {
        const tbody = document.getElementById('shiftOrdersTableBody');
        if (!tbody) return;

        const totalOrders = allOrders.length;
        const pageSize = this.closeOrdersPageSize || 15;
        const totalPages = Math.max(1, Math.ceil(totalOrders / pageSize));

        if (this.closeOrdersPage > totalPages) this.closeOrdersPage = totalPages;
        if (this.closeOrdersPage < 1) this.closeOrdersPage = 1;

        const startIdx = (this.closeOrdersPage - 1) * pageSize;
        const pageOrders = allOrders.slice(startIdx, startIdx + pageSize);

        const pageInfoEl = document.getElementById('closeOrdersPageInfo');
        const btnPrev = document.getElementById('btnClosePrevPage');
        const btnNext = document.getElementById('btnCloseNextPage');

        if (pageInfoEl) {
            const tmpl = I18nManager.t('pageInfo') || 'Page {current} of {total} ({count} orders)';
            pageInfoEl.textContent = tmpl.replace('{current}', this.closeOrdersPage).replace('{total}', totalPages).replace('{count}', totalOrders);
        }
        if (btnPrev) btnPrev.disabled = (this.closeOrdersPage <= 1);
        if (btnNext) btnNext.disabled = (this.closeOrdersPage >= totalPages);

        if (pageOrders.length === 0) {
            tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 2rem; color: var(--text-muted);">No sales recorded in current shift yet.</td></tr>`;
            return;
        }

        let html = '';
        pageOrders.forEach(ord => {
            const isCancelled = ord.status === 'cancelled';
            const isPaid = (ord.status === 'paid' || ord.payment_status === 'paid');
            const totalNum = parseFloat(ord.total_usd || 0);

            html += `
                <tr ${isCancelled ? 'style="opacity: 0.6; background: #fff5f5;"' : ''}>
                    <td style="font-weight: 700; color: var(--text-dark);">${this.escapeHtml(ord.order_number)}</td>
                    <td><span class="plate-pill">${this.escapeHtml(ord.plate_number)}</span></td>
                    <td style="font-weight: 600;">${this.escapeHtml(ord.customer_name || 'Valued Customer')}</td>
                    <td><span class="payment-chip ${(ord.payment_method || 'cash').toLowerCase()}">${this.escapeHtml(ord.payment_method || 'cash')}</span></td>
                    <td style="font-weight: 700; color: var(--primary);">$${totalNum.toFixed(2)}</td>
                    <td style="text-align: right; color: var(--text-muted); font-size: 0.82rem;">${this.escapeHtml((ord.created_at || '').substring(11, 16))}</td>
                </tr>
            `;
        });
        tbody.innerHTML = html;
    }

    // Requirement 18: Print report strictly matching screen data
    static async handlePrintDailyReport() {
        if (this.isFullscreen()) {
            this.wasFullscreenPreferred = true;
        }
        let report = this.currentDailyReportData;
        const selectedDate = document.getElementById('closeDateFilter')?.value || new Date().toISOString().slice(0, 10);
        const selectedDeviceId = parseInt(document.getElementById('closeDeviceFilter')?.value || 0);

        // If report is not yet loaded or doesn't match selected date/device, load it from back office
        if (!report || report.report_date !== selectedDate || (selectedDeviceId > 0 && report.device_id !== selectedDeviceId)) {
            try {
                const res = await PosApi.getDailyReport(selectedDate, selectedDeviceId);
                if (res && res.success) {
                    report = res;
                    this.currentDailyReportData = res;
                }
            } catch (e) {
                console.warn('Could not fetch daily report for print, using offline fallback', e);
            }
        }

        if (!report) {
            // Build offline fallback for selected date
            const rate = this.getExchangeRate();
            const allOrders = PosStorage.getSyncedOrders() || [];
            const dateOrders = allOrders.filter(o => (o.created_at || '').startsWith(selectedDate) || (o.paid_at || '').startsWith(selectedDate));

            let cashSales = 0, abaSales = 0, khqrSales = 0, totalSales = 0, discountTotal = 0;
            let paidCount = 0, unpaidCount = 0, cancelledCount = 0, unpaidSales = 0, cancelledSales = 0;

            dateOrders.forEach(o => {
                const isCancelled = o.status === 'cancelled';
                const isPaid = (o.status === 'paid' || o.payment_status === 'paid') && !isCancelled;
                const amt = parseFloat(o.total_usd || 0);
                const m = (o.payment_method || 'cash').toLowerCase();

                if (isCancelled) {
                    cancelledCount++;
                    cancelledSales += amt;
                } else if (isPaid) {
                    paidCount++;
                    totalSales += amt;
                    if (m === 'cash') cashSales += amt;
                    else if (m === 'aba') abaSales += amt;
                    else if (m === 'khqr') khqrSales += amt;
                } else {
                    unpaidCount++;
                    unpaidSales += amt;
                }
                if (!isCancelled) {
                    discountTotal += parseFloat(o.discount_usd || 0);
                }
            });

            report = {
                success: true,
                is_offline: true,
                report_date: selectedDate,
                total_sales_usd: totalSales,
                total_sales_khr: Math.round(totalSales * rate),
                cash_sales_usd: cashSales,
                cash_sales_khr: Math.round(cashSales * rate),
                aba_sales_usd: abaSales,
                aba_sales_khr: Math.round(abaSales * rate),
                khqr_sales_usd: khqrSales,
                khqr_sales_khr: Math.round(khqrSales * rate),
                expenses_usd: 0,
                expected_cash_usd: cashSales,
                expected_cash_khr: Math.round(cashSales * rate),
                discount_total_usd: discountTotal,
                total_orders: dateOrders.length,
                cancelled_orders: cancelledCount,
                cancelled_sales_usd: cancelledSales,
                paid_orders: paidCount,
                unpaid_orders: unpaidCount,
                unpaid_sales_usd: unpaidSales,
                orders: dateOrders,
                device_name: 'Local Register',
                is_closed: !!PosStorage.getDailyCloseStatus(selectedDate),
                close_record: PosStorage.getDailyCloseStatus(selectedDate)
            };
            this.currentDailyReportData = report;
        }

        this.renderDailyCloseZReport(report);
        document.getElementById('modalReceipt')?.classList.add('open');
    }

    // Cash Drawer Reconciliation
    static currentExpectedCashUsd = 0;

    static calculateDrawerVariance() {
        if ((this.currentUser?.role || '').toLowerCase() === 'cashier') {
            const diffUsdEl = document.getElementById('drawerDiffUsd');
            const diffKhrEl = document.getElementById('drawerDiffKhr');
            const badgeEl = document.getElementById('drawerStatusBadge');
            if (diffUsdEl) diffUsdEl.textContent = '*** BLIND ***';
            if (diffKhrEl) diffKhrEl.textContent = '*** BLIND ***';
            if (badgeEl) badgeEl.style.display = 'none';
            return;
        }

        const rate = this.getExchangeRate();

        const countUsd = parseFloat(document.getElementById('drawerCountUsd')?.value || 0);
        const countKhr = parseFloat(document.getElementById('drawerCountKhr')?.value || 0);
        const actualTotalUsd = countUsd + (countKhr / rate);

        const expectedUsd = this.currentExpectedCashUsd || 0;
        const diffUsd = actualTotalUsd - expectedUsd;
        const diffKhr = Math.round(diffUsd * rate);

        const diffUsdEl = document.getElementById('drawerDiffUsd');
        const diffKhrEl = document.getElementById('drawerDiffKhr');
        const badgeEl = document.getElementById('drawerStatusBadge');

        if (diffUsdEl) {
            const sign = diffUsd > 0.01 ? '+' : '';
            diffUsdEl.textContent = `${sign}$${diffUsd.toFixed(2)}`;
            if (Math.abs(diffUsd) < 0.05) {
                diffUsdEl.style.color = 'var(--success)';
            } else if (diffUsd > 0) {
                diffUsdEl.style.color = '#0284c7';
            } else {
                diffUsdEl.style.color = '#dc2626';
            }
        }

        if (diffKhrEl) {
            const sign = diffKhr > 0 ? '+' : '';
            diffKhrEl.textContent = `${sign}${diffKhr.toLocaleString()} ៛`;
        }

        if (badgeEl) {
            const lang = I18nManager.getLang();
            if (Math.abs(diffUsd) < 0.05) {
                badgeEl.textContent = lang === 'km' ? 'គ្រប់ចំនួន' : 'Balanced';
                badgeEl.style.background = '#ecfdf5';
                badgeEl.style.color = '#047857';
                badgeEl.style.borderColor = '#a7f3d0';
            } else if (diffUsd > 0) {
                badgeEl.textContent = lang === 'km' ? `លើស $${diffUsd.toFixed(2)}` : `Over +$${diffUsd.toFixed(2)}`;
                badgeEl.style.background = '#e0f2fe';
                badgeEl.style.color = '#0369a1';
                badgeEl.style.borderColor = '#bae6fd';
            } else {
                badgeEl.textContent = lang === 'km' ? `ខ្វះ $${Math.abs(diffUsd).toFixed(2)}` : `Short -$${Math.abs(diffUsd).toFixed(2)}`;
                badgeEl.style.background = '#fef2f2';
                badgeEl.style.color = '#b91c1c';
                badgeEl.style.borderColor = '#fecaca';
            }
        }
    }

    // Requirement 6: Close Day (Cashier or Manager PIN, Z-Report)
    static async closeDaySubmit() {
        const countUsd = parseFloat(document.getElementById('drawerCountUsd')?.value || 0);
        const countKhr = parseFloat(document.getElementById('drawerCountKhr')?.value || 0);
        const notes = document.getElementById('drawerNotes')?.value.trim() || '';

        this.requestManagerPin(
            "Close Day (Z-Report)",
            "Enter your PIN or Manager PIN to close the business day. All shifts must be closed first.",
            async (mgr) => {
                try {
                    const res = await PosApi.closeDayZReport(mgr.username, mgr.pin, countUsd, countKhr, notes);
                    this.lastCloseDayResult = res;
                    if (res && res.success) {
                        this.isDayClosed = true;
                        this.isDayLocked = true;
                        const closerRole = res.closed_by_role || (mgr.role ? mgr.role.charAt(0).toUpperCase() + mgr.role.slice(1) : 'Staff');
                        this.updateDayLockUI(true, `Sales are locked. Day closed by ${closerRole} ${res.closed_by_name || res.manager_name || mgr.username}.`);
                        this.showToastNotice('Daily Z-Report closed successfully! Register locked.', 'success');
                        await this.renderDailyClose();

                        // Offer printing or auto-print
                        if (res.slip && window.PosThermalPrinter) {
                            PosThermalPrinter.printCloseDaySlip(res.slip);
                        }

                        // If current logged-in user is cashier, close day locks them out of POS:
                        const curRole = (this.currentUser?.role || '').toLowerCase();
                        if (curRole === 'cashier') {
                            setTimeout(() => {
                                alert("Today is closed. Sales will open again tomorrow.");
                                this.handleLogout();
                            }, 1000);
                        }
                    } else {
                        this.showAppAlert(res?.error || 'Failed to close day', 'danger');
                    }
                } catch (err) {
                    this.lastCloseDayError = err.data?.message || err.message;
                    this.showAppAlert(err.data?.message || err.message, 'danger');
                }
            },
            'close_day'
        );
    }

    // Requirement 6: Reopen day (Manager PIN required)
    static async reopenDaySubmit() {
        const dateInput = document.getElementById('closeDateFilter');
        const selectedDate = dateInput?.value || new Date().toISOString().substring(0, 10);

        this.requestManagerPin(
            "Reopen Business Day",
            "Enter Manager PIN to reopen the closed day and resume sales.",
            async (mgr) => {
                try {
                    const res = await PosApi.reopenDailyClose(selectedDate, 'manager', mgr.id);
                    if (res && res.success) {
                        this.isDayClosed = false;
                        this.isDayLocked = false;
                        this.updateDayLockUI(false);
                        this.showToastNotice('Day reopened successfully! Sales resumed.', 'success');
                        await this.renderDailyClose();
                    } else {
                        this.showAppAlert(res?.message || 'Failed to reopen day', 'danger');
                    }
                } catch (err) {
                    this.showAppAlert(err.data?.message || err.message, 'danger');
                }
            }
        );
    }

    static saveDrawerAudit() {
        this.closeDaySubmit();
    }

    static handleMileageChange(val) {
        const mileage = parseInt(val);
        const reminderBox = document.getElementById('cartOilReminderBox');
        const nextMileageInput = document.getElementById('cartNextOilMileageInput');
        const nextDateInput = document.getElementById('cartNextOilDateInput');

        if (!mileage || mileage <= 0) {
            if (reminderBox) reminderBox.style.display = 'none';
            if (nextMileageInput) nextMileageInput.value = '';
            if (nextDateInput) nextDateInput.value = '';
            return;
        }

        const settings = this.getSettings();
        const defaultKm = parseInt(settings.default_oil_mileage) || 5000;
        const defaultMonths = parseInt(settings.default_oil_months) || 3;

        const nextMileage = mileage + defaultKm;
        const d = new Date();
        d.setMonth(d.getMonth() + defaultMonths);
        const nextDateStr = d.toISOString().substring(0, 10);

        if (nextMileageInput) nextMileageInput.value = nextMileage;
        if (nextDateInput) nextDateInput.value = nextDateStr;
        if (reminderBox) reminderBox.style.display = 'block';
    }

    // ========================================================
    // TODAY'S ORDERS VIEW (Requirement 8)
    // ========================================================
    static currentTodayOrdersList = [];
    static currentOrderFilter = 'all';

    static async renderTodayOrders(search = '', filter = 'all', useCached = false) {
        const tbody = document.getElementById('todayOrdersTableBody');
        if (!tbody) return;

        const errBanner = document.getElementById('ordersErrorBanner');
        if (errBanner) errBanner.style.display = 'none';

        // Requirement 10: Date picker & timezone date
        const dateInput = document.getElementById('ordersDateFilter');
        const todayStr = new Date().toISOString().substring(0, 10);
        if (dateInput && !dateInput.value) {
            dateInput.value = todayStr;
        }
        const selectedDate = dateInput ? dateInput.value : todayStr;

        let orders = [];
        if (useCached && this.currentTodayOrdersList && this.currentTodayOrdersList.length > 0) {
            orders = this.currentTodayOrdersList;
            if (search) {
                const s = search.toLowerCase();
                orders = orders.filter(o => (o.plate_number || '').toLowerCase().includes(s) || (o.customer_name || '').toLowerCase().includes(s) || (o.order_number || '').toLowerCase().includes(s));
            }
        } else {
            tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 2rem; color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> Loading orders...</td></tr>`;

            try {
                const res = await PosApi.getTodayOrders(search, selectedDate);
                if (res && res.success && Array.isArray(res.orders)) {
                    orders = res.orders;
                    this.currentTodayOrdersList = orders;
                    PosStorage.setTodayOrders(orders);
                } else {
                    throw new Error(res?.message || 'Failed to fetch orders');
                }
            } catch (e) {
                console.warn('Could not fetch orders from back office, using local storage fallback', e);
                // Requirement 12: Tell user if back office returns an error instead of silently showing old data
                if (errBanner) {
                    const errText = document.getElementById('ordersErrorText');
                    if (errText) errText.textContent = e.data?.message || e.message || I18nManager.t('ordersLoadError') || 'Failed to fetch orders from Back Office';
                    errBanner.style.display = 'flex';
                }
                // Requirement 12: Offline fallback filtered to chosen date
                const localOrders = PosStorage.getSyncedOrders() || [];
                orders = localOrders.filter(o => {
                    const cDate = (o.created_at || '').substring(0, 10);
                    const pDate = (o.paid_at || '').substring(0, 10);
                    const isUnpaidOpen = (o.payment_status === 'unpaid' || o.status === 'unpaid') && o.status !== 'cancelled' && selectedDate === todayStr;
                    return cDate === selectedDate || pDate === selectedDate || isUnpaidOpen;
                });
                if (search) {
                    const s = search.toLowerCase();
                    orders = orders.filter(o => (o.plate_number || '').toLowerCase().includes(s) || (o.customer_name || '').toLowerCase().includes(s) || (o.order_number || '').toLowerCase().includes(s));
                }
                this.currentTodayOrdersList = orders;
            }
        }

        // Requirement 11: Paid/unpaid badge fix (only paid if status/payment_status is paid)
        const allCount = orders.length;
        const paidCount = orders.filter(o => (o.status === 'paid' || o.payment_status === 'paid') && o.status !== 'cancelled').length;
        const unpaidCount = orders.filter(o => (o.status !== 'paid' && o.payment_status !== 'paid') && o.status !== 'cancelled').length;
        const cancelledCount = orders.filter(o => o.status === 'cancelled').length;

        document.getElementById('countAllOrders') && (document.getElementById('countAllOrders').textContent = allCount);
        document.getElementById('countPaidOrders') && (document.getElementById('countPaidOrders').textContent = paidCount);
        document.getElementById('countUnpaidOrders') && (document.getElementById('countUnpaidOrders').textContent = unpaidCount);
        document.getElementById('countCancelledOrders') && (document.getElementById('countCancelledOrders').textContent = cancelledCount);

        let filtered = orders;
        if (filter === 'paid') {
            filtered = orders.filter(o => (o.status === 'paid' || o.payment_status === 'paid') && o.status !== 'cancelled');
        } else if (filter === 'unpaid') {
            filtered = orders.filter(o => (o.status !== 'paid' && o.payment_status !== 'paid') && o.status !== 'cancelled');
        } else if (filter === 'cancelled') {
            filtered = orders.filter(o => o.status === 'cancelled');
        }

        const totalFiltered = filtered.length;
        const pageSize = this.ordersPageSize || 25;
        const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));

        if (this.ordersPage > totalPages) this.ordersPage = totalPages;
        if (this.ordersPage < 1) this.ordersPage = 1;

        if (totalFiltered === 0) {
            const noMsg = I18nManager.t('noOrdersFound') || 'No orders found matching this filter.';
            tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; padding: 2rem; color: var(--text-muted);">${noMsg}</td></tr>`;
            const pageInfoEl = document.getElementById('todayOrdersPageInfo');
            if (pageInfoEl) pageInfoEl.textContent = `${I18nManager.t('showingOrders') || 'Showing'} 0-0 ${I18nManager.t('ofTotal') || 'of'} 0`;
            const pageNumEl = document.getElementById('todayOrdersPageNumber');
            if (pageNumEl) pageNumEl.textContent = `${I18nManager.t('pageWord') || 'Page'} 1 / 1`;
            const prevBtn = document.getElementById('btnOrdersPrevPage');
            const nextBtn = document.getElementById('btnOrdersNextPage');
            const loadMoreBtn = document.getElementById('btnOrdersLoadMore');
            const showAllBtn = document.getElementById('btnOrdersShowAll');
            if (prevBtn) prevBtn.disabled = true;
            if (nextBtn) nextBtn.disabled = true;
            if (loadMoreBtn) loadMoreBtn.style.display = 'none';
            if (showAllBtn) showAllBtn.style.display = 'none';
            return;
        }

        const startIdx = (this.ordersPage - 1) * pageSize;
        const pageOrders = filtered.slice(startIdx, startIdx + pageSize);

        let html = '';
        const isCashier = (this.currentUser?.role || '').toLowerCase() === 'cashier';
        pageOrders.forEach(ord => {
            const isCancelled = (ord.status === 'cancelled');
            const isPaid = (ord.status === 'paid' || ord.payment_status === 'paid') && !isCancelled;
            const isPendingVerification = (ord.payment_status === 'pending_verification') && !isCancelled;
            const isUnpaid = !isPaid && !isCancelled && !isPendingVerification;

            // Merged Status Badge with payment method (Requirement 4: Pending Verification)
            let badgeHtml = '';
            if (isCancelled) {
                badgeHtml = `<span class="status-badge cancelled"><i class="fa-solid fa-ban"></i> ${I18nManager.t('statusCancelled') || 'Cancelled'}</span>`;
            } else if (isPendingVerification) {
                const rawMethod = (ord.payment_method || 'aba').toUpperCase();
                badgeHtml = `<span class="status-badge pending-verification"><i class="fa-solid fa-hourglass-half"></i> Pending Verification (${rawMethod})</span>`;
            } else if (isPaid) {
                const rawMethod = (ord.payment_method || 'cash').toLowerCase();
                let methodLabel = 'Cash';
                if (rawMethod === 'cash') methodLabel = I18nManager.t('cash') || 'Cash';
                else if (rawMethod === 'aba') methodLabel = 'ABA';
                else if (rawMethod === 'khqr') methodLabel = 'KHQR';
                else methodLabel = rawMethod.toUpperCase();

                const paidWord = I18nManager.t('statusPaid') || 'Paid';
                badgeHtml = `<span class="status-badge paid"><i class="fa-solid fa-circle-check"></i> ${paidWord} (${methodLabel})</span>`;
            } else {
                badgeHtml = `<span class="status-badge unpaid"><i class="fa-solid fa-clock"></i> ${I18nManager.t('statusUnpaid') || 'Unpaid'}</span>`;
            }

            // Plate vs Walk-in Neutral Tag
            const rawPlate = (ord.plate_number || '').trim();
            const isWalkIn = !rawPlate || /^(walk[\s\-_]?in|none|n\/a|-)$/i.test(rawPlate);
            const plateHtml = isWalkIn
                ? `<span class="plate-pill-neutral"><i class="fa-solid fa-person-walking"></i> ${this.escapeHtml(rawPlate || 'WALK-IN')}</span>`
                : `<span class="plate-pill"><i class="fa-solid fa-car-side" style="font-size: 0.72rem; opacity: 0.75;"></i> ${this.escapeHtml(rawPlate)}</span>`;

            const totalNum = parseFloat(ord.total_usd || 0);

            html += `
                <tr ${isCancelled ? 'style="opacity: 0.6; background: #fff5f5;"' : ''}>
                    <td style="font-weight: 700; color: var(--text-main); white-space: nowrap;">
                        <div style="font-size: 0.88rem; font-weight: 700; letter-spacing: -0.2px; white-space: nowrap;">${this.escapeHtml(ord.order_number)}</div>
                        <div style="font-size: 0.72rem; color: #94a3b8; font-weight: 500; margin-top: 3px; display: flex; align-items: center; gap: 0.28rem; white-space: nowrap;">
                            <i class="fa-regular fa-clock" style="font-size: 0.65rem;"></i> ${this.escapeHtml((ord.created_at || '').substring(11, 16))}
                        </div>
                    </td>
                    <td style="white-space: nowrap;">${plateHtml}</td>
                    <td style="white-space: nowrap;">
                        <div style="font-weight: 700; font-size: 0.88rem; color: var(--text-main);">${this.formatCustomerName(ord.customer_name)}</div>
                        ${ord.customer_phone ? `
                            <div style="font-size: 0.72rem; color: #94a3b8; font-weight: 500; margin-top: 3px; display: flex; align-items: center; gap: 0.28rem; white-space: nowrap;">
                                <i class="fa-solid fa-phone" style="font-size: 0.62rem;"></i> ${this.escapeHtml(ord.customer_phone)}
                            </div>
                        ` : ''}
                    </td>
                    <td style="font-size: 0.84rem; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-main);" title="${this.escapeHtml(ord.item_names || 'Standard Service')}">
                        ${this.escapeHtml(ord.item_names || 'Standard Service')}
                        ${ord.technician_recommendations ? `<div style="white-space: normal; color: #b45309; font-size: 0.72rem; margin-top: 4px;" title="Technician findings for cashier review"><i class="fa-solid fa-triangle-exclamation"></i> Recommendation to offer: ${this.escapeHtml(ord.technician_recommendations)}</div>` : ''}
                    </td>
                    <td style="text-align: right; font-weight: 800; font-size: 0.95rem; color: var(--primary); white-space: nowrap;">
                        $${totalNum.toFixed(2)}
                    </td>
                    <td style="white-space: nowrap;">
                        ${badgeHtml}
                        ${(!ord.receipt_printed_at && !isCancelled) ? `<span class="badge" style="background: #f59e0b; color: #fff; font-size: 0.72rem; padding: 2px 6px; border-radius: 4px; display: inline-flex; align-items: center; gap: 3px; margin-left: 4px;"><i class="fa-solid fa-receipt"></i> ${I18nManager.t('receiptPendingBadge') || 'Receipt Pending'}</span>` : ''}
                    </td>
                    <td style="text-align: right; white-space: nowrap;">
                        <div class="action-btn-group" style="justify-content: flex-end;">
                            ${isUnpaid ? `
                                <button type="button" class="btn btn-action-pay" data-action="pay-order" data-order-number="${this.escapeHtml(ord.order_number)}" title="${I18nManager.t('payOrder') || 'Pay Order'}">
                                    <i class="fa-solid fa-dollar-sign"></i> <span>${I18nManager.t('payOrder') || 'Pay'}</span>
                                </button>
                            ` : ''}
                            ${(isPendingVerification && !isCashier) ? `
                                <button type="button" class="btn btn-action-pay" style="background: #d97706; color: white;" data-action="verify-transfer" data-order-id="${ord.id || 0}" data-order-number="${this.escapeHtml(ord.order_number)}" title="Verify & Approve Slip">
                                    <i class="fa-solid fa-check-double"></i> <span>Verify</span>
                                </button>
                            ` : ''}
                            <button type="button" class="btn-icon-action" data-action="reprint" data-order-number="${this.escapeHtml(ord.order_number)}" title="Reprint Receipt">
                                <i class="fa-solid fa-print"></i>
                            </button>
                            <button type="button" class="btn-icon-action" style="color: var(--primary);" data-action="ticket" data-order-number="${this.escapeHtml(ord.order_number)}" title="Print Workshop Ticket">
                                <i class="fa-solid fa-ticket"></i>
                            </button>
                            ${(!isCancelled && !isCashier) ? `
                                <button type="button" class="btn-icon-action btn-icon-danger" data-action="cancel-order" data-order-number="${this.escapeHtml(ord.order_number)}" data-order-id="${ord.id || 0}" data-order-paid="${isPaid ? '1' : '0'}" title="Cancel Order">
                                    <i class="fa-solid fa-ban"></i>
                                </button>
                            ` : ''}
                        </div>
                    </td>
                </tr>
            `;
        });

        tbody.innerHTML = html;

        // Update pagination controls
        const pageInfoEl = document.getElementById('todayOrdersPageInfo');
        const pageNumEl = document.getElementById('todayOrdersPageNumber');
        const prevBtn = document.getElementById('btnOrdersPrevPage');
        const nextBtn = document.getElementById('btnOrdersNextPage');
        const loadMoreBtn = document.getElementById('btnOrdersLoadMore');
        const showAllBtn = document.getElementById('btnOrdersShowAll');

        const isKm = I18nManager.getLang() === 'km';
        const showingWord = I18nManager.t('showingOrders') || (isKm ? 'បង្ហាញ' : 'Showing');
        const ofWord = I18nManager.t('ofTotal') || (isKm ? 'នៃ' : 'of');
        const ordersWord = I18nManager.t('ordersWord') || (isKm ? 'វិក្កយបត្រ' : 'orders');
        const pageWord = I18nManager.t('pageWord') || (isKm ? 'ទំព័រ' : 'Page');

        const endIdx = Math.min(startIdx + pageOrders.length, totalFiltered);

        if (pageInfoEl) {
            pageInfoEl.textContent = `${showingWord} ${totalFiltered > 0 ? (startIdx + 1) : 0}-${endIdx} ${ofWord} ${totalFiltered} ${ordersWord}`;
        }
        if (pageNumEl) {
            pageNumEl.textContent = `${pageWord} ${this.ordersPage} / ${totalPages}`;
        }
        if (prevBtn) prevBtn.disabled = (this.ordersPage <= 1);
        if (nextBtn) nextBtn.disabled = (this.ordersPage >= totalPages);
        if (loadMoreBtn) loadMoreBtn.style.display = (endIdx < totalFiltered) ? 'inline-flex' : 'none';
        if (showAllBtn) showAllBtn.style.display = (totalFiltered > pageSize) ? 'inline-flex' : 'none';

        // Requirement 14: Safe event delegation without inline onclick injection
        tbody.onclick = (e) => {
            const btn = e.target.closest('[data-action]');
            if (!btn) return;
            const action = btn.getAttribute('data-action');
            const num = btn.getAttribute('data-order-number');
            const ord = (this.currentTodayOrdersList || []).find(o => o.order_number === num);

            if (action === 'pay-order' && ord) {
                this.openPayOrderModal(ord);
            } else if (action === 'reprint') {
                this.reprintReceipt(num);
            } else if (action === 'ticket') {
                this.printWasherTicket(num);
            } else if (action === 'verify-transfer') {
                const oId = parseInt(btn.getAttribute('data-order-id')) || (ord?.id || 0);
                this.requestManagerPin(
                    "Verify Bank Transfer",
                    `Enter Manager PIN to approve bank transfer and mark order #${num} as PAID`,
                    async (mgr) => {
                        try {
                            const res = await PosApi.approveBankTransfer(oId, mgr.username, mgr.pin);
                            if (res && res.success) {
                                PosApp.showToastNotice(`Order #${num} verified and approved by Manager ${res.manager_name || mgr.username}!`, 'success');
                                await PosApp.renderTodayOrders();
                            } else {
                                alert(res?.error || 'Verification failed');
                            }
                        } catch (err) {
                            alert(err.message || 'Verification failed');
                        }
                    }
                );
            } else if (action === 'cancel-order') {
                const oId = parseInt(btn.getAttribute('data-order-id')) || 0;
                const isPaid = btn.getAttribute('data-order-paid') === '1';
                this.openCancelOrderModal(oId, num, ord?.plate_number || '', isPaid);
            }
        };
    }

    // ========================================================
    // WASHER DUTY SCREEN (Requirement 13)
    // ========================================================
    // WASHER DUTY SCREEN (Requirement 3: show 3 bays and waiting list)
    // ========================================================
    static async renderWasherScreen() {
        const grid = document.getElementById('washerJobsGrid');
        if (!grid) return;

        const user = this.currentUser || PosStorage.getUser();

        // Control "Back to Register" visibility: only visible for Cashiers / Managers / Owners
        const curRole = (user?.role || this.currentUser?.role || '').toLowerCase();
        const canPos = (this.hasPermission('pos.access') || this.hasPermission('pos.create_order')) && curRole !== 'washer' && curRole !== 'technical' && curRole !== 'mechanic';
        const btnWasherBack = document.getElementById('btnWasherBackToPos');
        if (btnWasherBack) {
            btnWasherBack.style.setProperty('display', canPos ? 'inline-flex' : 'none', 'important');
        }

        // Requirement 3: Fetch bays and queue to populate the 3 bays board & waiting list
        await this.fetchBaysAndQueue(true);

        if (user && user.id) {
            try {
                const res = await PosApi.getQueue('washer', user.id);
                if (res && res.success) {
                    const count = parseInt(res.summary?.jobs_count || 0);

                    const subEl = document.getElementById('washerProfileSubtitle');
                    if (subEl) subEl.textContent = `${user.full_name} • ${count} completed jobs today`;
                }
            } catch (e) {
                console.warn('Could not load washer queue summary', e);
            }
        }

        // Render Washer Waiting List
        const washQueue = this.currentBaysData?.wash_queue || [];
        const isKm = (I18nManager.getLang() === 'km');
        const wBadge = document.getElementById('washerWaitingBadge');
        if (wBadge) wBadge.textContent = isKm ? `${washQueue.length} គ្រឿង` : `${washQueue.length} vehicles`;

        // Calculate Average Wait
        const avgWaitBadge = document.getElementById('washerAvgWaitBadge');
        if (avgWaitBadge) {
            const avgWait = washQueue.length ? Math.round(washQueue.reduce((s, q) => s + (parseInt(q.wait_minutes) || 0), 0) / washQueue.length) : 0;
            avgWaitBadge.textContent = isKm ? `រង់ចាំមធ្យម៖ ${avgWait} នាទី` : `Avg wait: ${avgWait} min`;
        }

        if (washQueue.length === 0) {
            grid.innerHTML = `
                <div class="washer-queue-empty-state">
                    <div class="washer-empty-icon-wrap">
                        <i class="fa-solid fa-car-side"></i>
                    </div>
                    <div class="washer-empty-title">${I18nManager.t('noCarsWaiting') || 'Queue is empty'}</div>
                    <div class="washer-empty-subtitle">New arrivals admitted at the register will appear here automatically</div>
                </div>
            `;
            return;
        }

        // Check if there are free wash bays
        const freeWashBays = (this.currentBaysData?.bays || []).filter(b => b.bay_type === 'wash' && b.status === 'free');
        const firstFreeBay = freeWashBays.length > 0 ? freeWashBays[0] : null;

        let html = '';
        washQueue.forEach((item, i) => {
            const isNext = (i === 0 || item.position === 1 || item.is_next);
            const cardClass = isNext ? 'is-first' : '';
            const posClass = isNext ? 'pos-first' : 'pos-subsequent';
            const waitMin = parseInt(item.wait_minutes) || 0;
            const waitClass = waitMin >= 18 ? 'wait-danger' : waitMin >= 12 ? 'wait-warn' : 'wait-normal';

            // Service tags split
            const srvText = item.service_names ? this.stripHtml(item.service_names) : 'Car Wash Service';
            const srvList = srvText.split(/[+,•]/).map(s => s.trim()).filter(Boolean);
            let servicesPills = '';
            srvList.forEach(s => {
                servicesPills += `<span class="service-tag">${this.escapeHtml(s)}</span>`;
            });
            if (!servicesPills) {
                servicesPills = `<span class="service-tag">${this.escapeHtml(srvText)}</span>`;
            }

            let actionBtn = '';
            if (firstFreeBay) {
                const btnClass = isNext ? 'btn-first' : 'btn-sub';
                const rawName = firstFreeBay.bay_name || String(firstFreeBay.id);
                const bName = rawName.toLowerCase().startsWith('bay') ? rawName : `Bay ${rawName}`;
                const pullText = isKm ? `ដាក់ចូល ${bName}` : `Pull into ${bName}`;
                actionBtn = `
                    <button type="button" class="btn-queue-pull ${btnClass}" ${!this.isOnline ? 'disabled title="Offline"' : ''} onclick="PosApp.handleWasherAssignBay(${firstFreeBay.id}, ${item.order_id}, '${this.escapeHtml(item.plate_number)}', '${this.escapeHtml(firstFreeBay.bay_name)}', event.currentTarget)">
                        <i class="fa-solid fa-arrow-left mr-1"></i> ${pullText}
                    </button>
                `;
            }

            const customerName = item.customer_name || 'Walk-in Guest';
            const vehicleCar = (item.vehicle_type || 'Vehicle').toUpperCase();

            html += `
                <div class="queue-item-card ${cardClass}">
                    <div class="queue-item-top">
                        <div class="queue-id-plate-group">
                            <span class="queue-pos-badge ${posClass}">${isNext ? '<i class="fa-solid fa-bolt"></i> 1st (Next)' : `#${i + 1}`}</span>
                            <div class="plate-badge-dark mono-mini">
                                <i class="fa-solid fa-car mr-1"></i>${this.escapeHtml(item.plate_number)}
                            </div>
                            <div class="queue-customer-info">
                                <div class="queue-customer-name">${this.escapeHtml(customerName)}</div>
                                <div class="queue-vehicle-type">${this.escapeHtml(vehicleCar)}</div>
                            </div>
                        </div>
                        <div class="queue-tags-col">
                            <span class="wait-time-pill ${waitClass}">
                                <i class="fa-regular fa-clock"></i> <span>${waitMin}m wait</span>
                            </span>
                        </div>
                    </div>
                    <div class="queue-service-pills-row">
                        ${servicesPills}
                    </div>
                    ${actionBtn}
                </div>
            `;
        });

        grid.innerHTML = html;
    }

    // ========================================================
    // TECHNICAL & MECHANIC SCREEN (Requirements 3: Handover, Tasks, Checklist, Camera, Parts, Badges)
    // ========================================================
    static currentTechData = null;
    static currentMechanicTab = 'queue';
    static activeOilLiters = null;
    static selectedActiveJobIndex = 0;
    static techTimerInterval = null;

    static switchMechanicTab(tabName) {
        this.currentMechanicTab = tabName;
        const qBtn = document.getElementById('tabBtnQueue');
        const iBtn = document.getElementById('tabBtnInspection');
        const cBtn = document.getElementById('tabBtnCompleted');
        const qPane = document.getElementById('paneQueue');
        const iPane = document.getElementById('paneInspection');
        const cPane = document.getElementById('paneCompleted');

        if (qBtn) qBtn.classList.toggle('active', tabName === 'queue');
        if (iBtn) iBtn.classList.toggle('active', tabName === 'inspection');
        if (cBtn) cBtn.classList.toggle('active', tabName === 'completed');

        if (qPane) qPane.style.display = (tabName === 'queue') ? 'flex' : 'none';
        if (iPane) iPane.style.display = (tabName === 'inspection') ? 'flex' : 'none';
        if (cPane) cPane.style.display = (tabName === 'completed') ? 'flex' : 'none';
    }

    static handleAdjustOil(delta) {
        const input = document.getElementById('oilVolInput');
        const currentValue = Number.isFinite(parseFloat(input?.value)) ? parseFloat(input.value) : 0;
        this.activeOilLiters = Math.max(0, Math.round((currentValue + delta) * 10) / 10);
        if (input) input.value = this.activeOilLiters > 0 ? this.activeOilLiters.toFixed(1) : '';
    }

    static updateLiftTimer(startTimeStr, targetMinutes = 30) {
        const timerEl = document.getElementById('liftTimer');
        if (!timerEl) return;
        if (!startTimeStr) {
            timerEl.textContent = '00:00';
            return;
        }
        const startDt = new Date(startTimeStr.replace(' ', 'T')).getTime();
        const now = Date.now();
        const diffSec = Math.max(0, Math.floor((now - startDt) / 1000));
        const mins = Math.floor(diffSec / 60);
        const secs = diffSec % 60;
        timerEl.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
        timerEl.classList.toggle('is-overdue', diffSec > Math.max(1, Number(targetMinutes) || 30) * 60);
    }

    static selectActiveJob(idx) {
        this.selectedActiveJobIndex = idx;
        this.renderMechanicScreen();
    }

    static async renderMechanicScreen() {
        const liftCol = document.getElementById('mechanicLiftColumn');
        const rightCol = document.getElementById('mechanicRightColumn');

        const user = PosStorage.getUser();
        if (!user) return;

        const isKm = (I18nManager.currentLocale === 'km');
        const curRole = (user.role || '').toLowerCase();
        const canPosAccess = user.permissions?.includes('pos.access') || ['owner', 'admin', 'manager', 'cashier'].includes(curRole);

        // Role-based visibility for "Back to Register" button
        const btnBack = document.getElementById('btnMechanicBackToPos');
        if (btnBack) {
            if (!canPosAccess || curRole === 'mechanic' || curRole === 'washer' || curRole === 'technical') {
                btnBack.style.setProperty('display', 'none', 'important');
            } else {
                btnBack.style.removeProperty('display');
            }
        }

        try {
            const res = await PosApi.getTechnicalJobs(user.id);
            if (res && res.success) {
                this.currentTechData = res;

                const handoverCars = res.waiting_handover || [];
                const activeJobs = res.active_jobs || [];
                const completedJobs = res.completed_jobs || [];

                // Update legacy badge elements if present
                const handoverBadge = document.getElementById('techHandoverBadge');
                if (handoverBadge) handoverBadge.textContent = handoverCars.length;
                const activeBadge = document.getElementById('techActiveBadge');
                if (activeBadge) activeBadge.textContent = activeJobs.length;

                // Update Live Summary Pill in Section Header
                const liveSummary = document.getElementById('mechanicLiveSummary');
                const statusCountsPill = document.getElementById('mechanicStatusCountsPill');
                if (liveSummary) {
                    if (activeJobs.length > 0) {
                        const inServiceTxt = isKm 
                            ? `${activeJobs.length} កំពុងលើកស្ទូច • ${handoverCars.length} ក្នុងជួរ`
                            : `${activeJobs.length} on hoist &bull; ${handoverCars.length} in queue`;
                        liveSummary.innerHTML = inServiceTxt;
                        if (statusCountsPill) {
                            statusCountsPill.className = 'queue-bay-capacity-pill is-busy';
                            const iconEl = statusCountsPill.querySelector('i');
                            if (iconEl) iconEl.className = 'fa-solid fa-gear fa-spin mr-1';
                        }
                    } else {
                        const freeTxt = isKm 
                            ? (handoverCars.length > 0 ? `ស្ទូចទំនេរ • ${handoverCars.length} ក្នុងជួរ` : 'ស្ទូចទំនេរ &bull; ត្រៀមរួចរាល់')
                            : (handoverCars.length > 0 ? `Hoist Standby &bull; ${handoverCars.length} in queue` : 'Hoist Ready &bull; Standby');
                        liveSummary.innerHTML = freeTxt;
                        if (statusCountsPill) {
                            statusCountsPill.className = 'queue-bay-capacity-pill';
                            const iconEl = statusCountsPill.querySelector('i');
                            if (iconEl) iconEl.className = 'fa-solid fa-circle-check text-success mr-1';
                        }
                    }
                }

                // Auto-select tab if default
                if (activeJobs.length > 0 && handoverCars.length === 0 && this.currentMechanicTab === 'queue') {
                    this.currentMechanicTab = 'inspection';
                } else if (handoverCars.length > 0 && activeJobs.length === 0) {
                    this.currentMechanicTab = 'queue';
                }

                // If user selected an index out of bounds, reset
                if (this.selectedActiveJobIndex >= activeJobs.length) {
                    this.selectedActiveJobIndex = 0;
                }
                const primaryJob = activeJobs[this.selectedActiveJobIndex] || null;

                // Stop any running timer interval
                if (this.techTimerInterval) {
                    clearInterval(this.techTimerInterval);
                    this.techTimerInterval = null;
                }

                // ----------------------------------------------------
                // 1. RENDER LEFT COLUMN (HERO LIFT WORKSTATION)
                // ----------------------------------------------------
                if (liftCol) {
                    if (!primaryJob) {
                        // Bay 4 Free / Ready State
                        const bayTitle = isKm ? 'បន្ទប់ទី ៤ • បន្ទប់ជួសជុល & បច្ចេកទេស' : 'Bay 4 &bull; Technical Service Bay';
                        const baySub = isKm ? 'ស្ទូចត្រៀមរួចរាល់ • ទំនេរ' : 'Hoist Ready &bull; Standby';
                        const bayChip = isKm ? 'បន្ទប់ទំនេរ' : 'Bay Available';
                        const noActiveTitle = isKm ? 'មិនមានយានយន្តនៅលើស្ទូចទេ' : 'No Active Vehicle on Hoist';
                        const noActiveDesc = isKm 
                            ? 'បន្ទប់ទី ៤ ស្អាត និងស្ថិតក្នុងស្ថានភាពរួចរាល់។ សូមទាញយានយន្តពីជួរផ្ទេរចេញពីកន្លែងលាង ដើម្បីចាប់ផ្តើមការងារ។'
                            : 'Bay 4 is clean and standing by for vehicle maintenance. Pull incoming vehicles from the wash handover queue to start service.';
                        const refreshTxt = isKm ? 'ផ្ទុកទិន្នន័យឡើងវិញ' : 'Refresh Station';

                        liftCol.innerHTML = `
                            <article class="lift-hero-card border-free">
                                <span class="lift-accent-stripe accent-free"></span>
                                <div class="lift-top-row">
                                    <div class="lift-id-group">
                                        <div class="lift-tile tile-free">4</div>
                                        <div class="lift-title-box">
                                            <div class="title">${bayTitle}</div>
                                            <div class="subtitle sub-free"><i class="fa-solid fa-circle-check"></i> ${baySub}</div>
                                        </div>
                                    </div>
                                    <span class="lift-chip chip-free">
                                        <i class="fa-solid fa-check"></i> ${bayChip}
                                    </span>
                                </div>

                                <div class="lift-free-box">
                                    <div class="lift-free-circle"><i class="fa-solid fa-wrench"></i></div>
                                    <div>
                                        <div class="lift-free-title">${noActiveTitle}</div>
                                        <div class="lift-free-subtitle">${noActiveDesc}</div>
                                    </div>
                                </div>

                                <div>
                                    ${handoverCars.length > 0 ? `
                                        <div class="handover-callout-card">
                                            <div class="handover-callout-text">
                                                <i class="fa-solid fa-car-wash" style="color: #0284c7;"></i>
                                                ${isKm ? `មានយានយន្ត ${handoverCars.length} គ្រឿង ផ្ទេរពីកន្លែងលាងរង់ចាំការជួសជុល` : `${handoverCars.length} vehicle(s) ready in wash handover queue`}
                                            </div>
                                            <button type="button" class="btn-pullin-blue" style="max-width: 320px; margin: 0 auto;" onclick="PosApp.switchMechanicTab('queue')">
                                                <i class="fa-solid fa-arrow-right"></i> <span>${isKm ? 'មើលជួរផ្ទេរពីកន្លែងលាង' : 'View Wash Handover Queue'}</span>
                                            </button>
                                        </div>
                                    ` : `
                                        <div class="lift-ready-indicator">
                                            <i class="fa-solid fa-circle-check text-success mr-1"></i>
                                            <span>${isKm ? 'រួចរាល់សម្រាប់ទទួលយានយន្តបន្ទាប់។' : 'Ready for next incoming vehicle.'}</span>
                                        </div>
                                    `}
                                </div>

                                <div class="lift-actions-row">
                                    <button type="button" class="btn-hoist-sub" style="flex: 1; justify-content: center; padding: 0.95rem; font-size: 0.95rem;" onclick="PosApp.renderMechanicScreen()">
                                        <i class="fa-solid fa-rotate"></i> <span>${refreshTxt}</span>
                                    </button>
                                </div>
                            </article>
                        `;
                    } else {
                        // Vehicle on Hoist
                        const ord = primaryJob.order;
                        const tasks = (primaryJob.tasks || []).filter(task =>
                            String(task.status || '').toLowerCase() !== 'cancelled'
                        );
                        const checklists = primaryJob.checklists || [];
                        const engineOilProducts = this.currentTechData?.available_engine_oils || [];
                        const defaultOilProduct = engineOilProducts.find(product => Number(product.stock_qty) > 0) || engineOilProducts[0];
                        const oilProductOptions = engineOilProducts.map(product => `<option value="${Number(product.id)}" ${defaultOilProduct && Number(defaultOilProduct.id) === Number(product.id) ? 'selected' : ''}>${this.escapeHtml(product.name_en)} · ${Number(product.stock_qty)} ${this.escapeHtml(product.unit || 'units')} available</option>`).join('');
                        const totalTasks = tasks.length;
                        const doneTasks = tasks.filter(t => t.status === 'completed').length;
                        const taskPercent = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0;
                        const bayNum = ord.bay_name?.match(/\d+/)?.[0] || '4';

                        // Start timer ticker
                        if (ord.started_at) {
                            this.techTimerInterval = setInterval(() => PosApp.updateLiftTimer(ord.started_at, ord.estimated_duration_minutes || ord.target_minutes || 30), 1000);
                        }

                        // Vehicle switcher row if multiple active jobs
                        let jobSwitcherHtml = '';
                        if (activeJobs.length > 1) {
                            jobSwitcherHtml = `
                                <div style="display: flex; gap: 0.5rem; margin-bottom: 0.65rem; overflow-x: auto; padding-bottom: 2px;">
                                    ${activeJobs.map((j, i) => `
                                        <button type="button" class="btn btn-sm ${i === this.selectedActiveJobIndex ? 'btn-primary' : 'btn-outline'}" style="font-weight: 800; white-space: nowrap; border-radius: 9999px; padding: 4px 12px;" onclick="PosApp.selectActiveJob(${i})">
                                            <i class="fa-solid fa-car mr-1"></i> ${this.escapeHtml(j.order?.plate_number || `Job #${i + 1}`)} (${this.escapeHtml(j.order?.bay_name || 'Bay')})
                                        </button>
                                    `).join('')}
                                </div>
                            `;
                        }

                        // Tasks stage tiles
                        let tasksHtml = '';
                        if (tasks.length === 0) {
                            tasksHtml = `<div style="grid-column: 1 / -1; padding: 0.75rem; text-align: center; color: var(--text-muted); font-size: 0.85rem;">${isKm ? 'នីតិវិធីជួសជុលស្តង់ដារកំពុងដំណើរការ' : 'Standard service procedure in progress'}</div>`;
                        } else {
                            tasks.forEach((t, idx) => {
                                const isDone = (t.status === 'completed');
                                const isWorking = (t.status === 'in_progress');
                                const stageClass = isDone ? 'is-done' : (isWorking ? 'is-active' : 'is-pending');
                                const icon = isDone ? '<i class="fa-solid fa-check"></i>' : (isWorking ? '<i class="fa-solid fa-play"></i>' : '<i class="fa-regular fa-circle"></i>');
                                let clickAction = '';
                                if (!isDone) {
                                    clickAction = isWorking ? `onclick="PosApp.handleFinishTechTask(${t.id})"` : `onclick="PosApp.handleStartTechTask(${t.id})"`;
                                } else {
                                    clickAction = `onclick="PosApp.showToastNotice('${isKm ? 'ភារកិច្ចនេះបានបញ្ចប់រួចរាល់ហើយ' : 'Task already completed'}', 'info')"`;
                                }

                                // Clean up task title for concise display
                                let cleanTitle = t.title || 'Technical Procedure';
                                if (/engine oil change/i.test(cleanTitle)) cleanTitle = isKm ? 'បង្ហូរ & ប្តូរប្រេងម៉ាស៊ីន' : 'Drain & Refill Engine Oil';
                                else if (/safety inspection/i.test(cleanTitle)) cleanTitle = isKm ? 'ត្រួតពិនិត្យសុវត្ថិភាព' : 'Multi-Point Inspection';

                                tasksHtml += `
                                    <button type="button" class="btn-stage-tile ${stageClass}" ${clickAction} title="${this.escapeHtml(t.title)} (Lane: ${t.lane || 'Lane 1'})">
                                        <div class="stage-tile-icon">${icon}</div>
                                        <div class="stage-tile-title">${idx + 1}. ${this.escapeHtml(cleanTitle)}</div>
                                    </button>
                                `;
                            });
                        }

                        const bayTitle = isKm ? 'បន្ទប់ទី ៤ • បន្ទប់ជួសជុល & បច្ចេកទេស' : `${this.escapeHtml(ord.bay_name || 'Technical Service Bay')}`;
                        const hoistSub = isKm ? 'ស្ទូចយានយន្តទី ១ • កម្ពស់ ១.៨៥ម' : 'Vehicle Hoist 1 &bull; Elevated 1.85m';
                        const inServiceTxt = isKm ? 'កំពុងជួសជុល' : 'In Service';
                        const custName = this.escapeHtml(ord.customer_name || (isKm ? 'ភ្ញៀវទូទៅ' : 'Walk-in Guest'));
                        const vehType = this.escapeHtml(ord.vehicle_type || 'Car');
                        const targetTimerTxt = isKm ? 'នៃគោលដៅ ៣០ នាទី' : 'of 30m target';
                        const stagesTitle = isKm ? 'ដំណាក់កាលអនុវត្តការងារ (ចុចដើម្បីបន្ត)' : 'Procedural Execution Stages (Tap to Progress)';
                        const oilDispensedTxt = isKm ? 'ប្រេងម៉ាស៊ីនចាក់រួច៖' : 'Engine Oil Dispensed:';
                        const partsPendingTxt = isKm ? 'រង់ចាំគ្រឿងបន្លាស់' : 'Parts Pending';
                        const reqPartsTxt = isKm ? 'ស្នើសុំគ្រឿងបន្លាស់ / ប្រេង' : 'Request Spare / Oil';
                        const completeBtnTxt = primaryJob.has_wash_service ? 'Finish &amp; Send to Wash' : 'Finish &amp; Ready for Pick Up';
                        const defaultOilLiters = Number(ord.oil_capacity_liters) > 0 ? Number(ord.oil_capacity_liters).toFixed(1) : '';
                        const notesBtnTxt = isKm ? 'កំណត់ចំណាំ' : 'Notes';

                        liftCol.innerHTML = `
                            ${jobSwitcherHtml}
                            <article class="lift-hero-card">
                                <span class="lift-accent-stripe"></span>

                                <!-- Top Row -->
                                <div class="lift-top-row">
                                    <div class="lift-id-group">
                                        <div class="lift-tile">${bayNum}</div>
                                        <div class="lift-title-box">
                                            <div class="title">${bayTitle}</div>
                                            <div class="subtitle"><i class="fa-solid fa-shield-halved"></i> ${hoistSub}</div>
                                        </div>
                                    </div>
                                    <span class="lift-chip" id="liftChip">
                                        <i class="fa-solid fa-gear fa-spin"></i> ${inServiceTxt}
                                    </span>
                                </div>

                                <!-- Big Bold Vehicle Block -->
                                <div class="vehicle-block">
                                    <div class="plate-meta-group">
                                        <div class="plate-badge-dark mono" id="liftPlate">
                                            <i class="fa-solid fa-car mr-1"></i>${this.escapeHtml(ord.plate_number)}
                                        </div>
                                        <div class="vehicle-info">
                                            <div class="vehicle-car" id="liftCar">${custName} (${vehType})</div>
                                            <div class="vehicle-service" id="liftSvc">${this.escapeHtml(ord.service_names || 'Technical Service')} &bull; #${this.escapeHtml(ord.order_number)}</div>
                                        </div>
                                    </div>
                                    <div class="timer-box">
                                        <div class="timer-clock mono" id="liftTimer">--:--</div>
                                        <div class="timer-sub">${targetTimerTxt}</div>
                                    </div>
                                </div>

                                <!-- Big Tactile 4-Stage Task Buttons -->
                                <div class="stage-buttons-box">
                                    <div class="stage-buttons-header">
                                        <span>${stagesTitle}</span>
                                        <span id="stageProgressTxt" style="color: #0284c7; font-weight: 800;">${doneTasks} / ${totalTasks} ${isKm ? 'បានបញ្ចប់' : 'Completed'} (${taskPercent}%)</span>
                                    </div>
                                    <div class="stage-buttons-grid">
                                        ${tasksHtml}
                                    </div>
                                </div>

                                <!-- Big Quick Oil Dispenser & Parts Bar -->
                                <div class="quick-controls-row">
                                    ${tasks.some(task => task.task_type === 'oil_change') ? `<div class="fluid-pill">
                                        <i class="fa-solid fa-oil-can" style="color: #ea580c; font-size: 1.25rem;"></i>
                                        <span>${oilDispensedTxt}</span>
                                        <select id="oilProductSelect" aria-label="Engine oil product" required>
                                            <option value="">Select oil product</option>${oilProductOptions}
                                        </select>
                                        <div class="fluid-adjuster">
                                            <button type="button" class="btn-big-step" onclick="PosApp.handleAdjustOil(-0.1)" aria-label="Decrease actual oil used">-</button>
                                            <input type="number" id="oilVolInput" min="0.1" step="0.1" inputmode="decimal" placeholder="Actual L" value="${defaultOilLiters}" style="width: 4.5rem; max-width: 20vw; box-sizing: border-box; text-align: center;" aria-label="Actual oil used in liters">
                                            <button type="button" class="btn-big-step" onclick="PosApp.handleAdjustOil(+0.1)" aria-label="Increase actual oil used">+</button>
                                        </div>
                                    </div>` : ''}

                                    <button type="button" class="btn-parts-pill" onclick="PosApp.openRequestPartsModal(${ord.id}, '${this.escapeHtml(ord.plate_number)}')">
                                        <i class="fa-solid fa-boxes-stacked" style="color: #0284c7; font-size: 1.1rem;"></i>
                                        <span id="partsCountText">${isKm ? 'គ្រឿងបន្លាស់ឃ្លាំង' : 'Warehouse Parts'}: ${ord.has_pending_parts_request ? partsPendingTxt : reqPartsTxt}</span>
                                    </button>
                                </div>

                                <!-- Giant Bottom Action Buttons -->
                                <div class="lift-actions-row">
                                    <button type="button" class="btn-complete-green" onclick="PosApp.handleFinishTechJob(${ord.id}, '${this.escapeHtml(ord.plate_number)}')">
                                        <i class="fa-solid fa-circle-check" style="font-size: 1.35rem;"></i>
                                        <span>${completeBtnTxt}</span>
                                    </button>
                                    <button type="button" class="btn-hoist-sub" onclick="PosApp.openEditRepairNotesModal(${ord.id}, '${this.escapeHtml(ord.order_number)}', '${this.escapeHtml(ord.plate_number)}', '${this.escapeHtml(ord.repair_notes || '')}')" title="${notesBtnTxt}">
                                        <i class="fa-solid fa-file-lines"></i> <span>${notesBtnTxt}</span>
                                    </button>
                                </div>
                            </article>
                        `;

                        // Initial timer text
                        PosApp.updateLiftTimer(ord.started_at, ord.estimated_duration_minutes || ord.target_minutes || 30);
                    }
                }

                // ----------------------------------------------------
                // 2. RENDER RIGHT COLUMN (QUEUE & INSPECTION BIG TOUCH TABS)
                // ----------------------------------------------------
                if (rightCol) {
                    const primaryJobChecklists = primaryJob?.checklists || [];
                    const primaryJobOrder = primaryJob?.order || null;
                    const totalChk = primaryJobChecklists.length;
                    const passedChk = primaryJobChecklists.filter(ci => ci.status === 'pass').length;
                    const isInspectionComplete = (totalChk > 0 && passedChk >= totalChk);

                    // Queue HTML
                    let queueHtml = '';
                    if (handoverCars.length === 0) {
                        queueHtml = `
                            <div class="empty-state-modern">
                                <div class="empty-icon-circle blue">
                                    <i class="fa-solid fa-wrench"></i>
                                </div>
                                <div class="empty-title">${isKm ? 'មិនទាន់មានយានយន្តក្នុងជួរទេ' : 'No Cars Waiting'}</div>
                                <div class="empty-desc">${isKm ? 'យានយន្តមកដល់ថ្មី ឬផ្ទេរចេញពីកន្លែងលាង នឹងបង្ហាញនៅទីនេះដោយស្វ័យប្រវត្តិ។' : 'New arrivals and vehicles moving from wash will arrive here automatically.'}</div>
                            </div>
                        `;
                    } else {
                        handoverCars.forEach(car => {
                            const cName = this.escapeHtml(car.customer_name || (isKm ? 'ភ្ញៀវទូទៅ' : 'Walk-in Guest'));
                            const vType = this.escapeHtml(car.vehicle_type || 'Car');
                            const pullBtnTxt = isKm ? 'ទាញឡើងលើស្ទូចបន្ទប់ទី ៤' : 'PULL ONTO BAY 4 LIFT';
                            const isHandover = (car.tech_task_status === 'ready_for_tech' || car.is_waiting_wash_handover);
                            const readyTxt = isHandover 
                                ? (isKm ? 'លាងរួចរាល់ • ត្រៀម' : 'Wash Finished &bull; Ready')
                                : (isKm ? 'មកដល់ថ្មី • ត្រៀម' : 'New Arrival &bull; Ready');
                            const readyIcon = isHandover ? 'fa-water' : 'fa-car-side';

                            queueHtml += `
                                <div class="queue-card card-shadow">
                                    <div class="queue-card-top">
                                        <span class="queue-plate-dark mono"><i class="fa-solid fa-car mr-1"></i>${this.escapeHtml(car.plate_number)}</span>
                                        <span class="queue-origin-badge">
                                            <i class="fa-solid ${readyIcon}"></i> ${readyTxt}
                                        </span>
                                    </div>
                                    <div>
                                        <div class="queue-car-title">${cName} &bull; ${vType}</div>
                                        <div class="queue-car-svc">${this.escapeHtml(car.service_names || 'Technical Service')}</div>
                                    </div>
                                    <button type="button" class="btn-pullin-blue" onclick="PosApp.handleReceiveFromWash(${car.id}, '${this.escapeHtml(car.plate_number)}')">
                                        <i class="fa-solid fa-arrow-down-to-bracket"></i> <span>${pullBtnTxt}</span>
                                    </button>
                                </div>
                            `;
                        });
                    }

                    // Inspection HTML
                    let chkHtml = '';
                    if (primaryJobChecklists.length === 0) {
                        const noInspectTitle = isKm 
                            ? (primaryJob ? 'មិនតម្រូវឱ្យមានការត្រួតពិនិត្យទេ' : 'មិនមានយានយន្តនៅលើស្ទូចទេ')
                            : (primaryJob ? 'No Inspection Items Required' : 'No Vehicle on Hoist');
                        const noInspectDesc = isKm
                            ? (primaryJob ? 'សេវាកម្មនេះមិនតម្រូវឱ្យមានការត្រួតពិនិត្យចំណុចសុវត្ថិភាពទេ។' : 'សូមទាញយានយន្តឡើងលើស្ទូច ដើម្បីធ្វើការត្រួតពិនិត្យសុវត្ថិភាព។')
                            : (primaryJob ? 'This service does not require safety inspection checklist items.' : 'Pull a vehicle onto the hoist to perform its safety inspection.');

                        chkHtml = `
                            <div class="empty-state-modern">
                                <div class="empty-icon-circle slate">
                                    <i class="fa-solid fa-clipboard-check"></i>
                                </div>
                                <div class="empty-title">${noInspectTitle}</div>
                                <div class="empty-desc">${noInspectDesc}</div>
                            </div>
                        `;
                    } else {
                        const passAllTxt = isKm ? 'ជាប់ទាំងអស់គ្រប់ចំណុចត្រួតពិនិត្យ' : 'PASS ALL INSPECTION POINTS';
                        primaryJobChecklists.forEach(ci => {
                            const curStatus = ci.status || 'pending';
                            const isPassed = (curStatus === 'pass');
                            const isCaution = (curStatus === 'caution');
                            const isFailed = (curStatus === 'fail');
                                            const inspectionRules = {
                                                car_brake_pad_thickness: { standard: 'Minimum 3.0 mm', min: 0, max: 20, unit: 'mm' },
                                                car_tire_tread_depth: { standard: 'Minimum 2.0 mm', min: 0, max: 15, unit: 'mm' },
                                                bike_front_tire_depth: { standard: 'Minimum 2.0 mm', min: 0, max: 15, unit: 'mm' },
                                                bike_rear_tire_depth: { standard: 'Minimum 2.0 mm', min: 0, max: 15, unit: 'mm' },
                                                car_battery_voltage: { standard: 'Reference: 12.4–12.8 V', min: 0, max: 16, unit: 'V' },
                                                bike_battery_voltage: { standard: 'Reference: 12.4–12.8 V', min: 0, max: 16, unit: 'V' },
                                                bike_front_brake: { standard: 'Brakes engage smoothly; no excessive play.' },
                                                bike_rear_brake: { standard: 'Brakes engage smoothly; no excessive play.' },
                                                bike_chain_condition: { standard: 'Within vehicle specification; lubricated.' },
                                                bike_oil_leak: { standard: 'No visible oil leaks.' },
                                                car_fluid_leaks: { standard: 'No visible fluid leaks.' },
                                                car_lights: { standard: 'All lights and indicators operational.' },
                                                car_wipers: { standard: 'Wipers clear the windshield.' }
                                            };
                                            const inspectionRule = inspectionRules[ci.item_key] || { standard: 'Check against the vehicle manufacturer specification.' };
                                            const needsMeasurement = Number.isFinite(inspectionRule.min) && Number.isFinite(inspectionRule.max);
                            const cardClass = isPassed ? 'is-passed' : (isFailed ? 'is-fail' : (isCaution ? 'is-warn' : ''));

                            chkHtml += `
                                <div class="inspect-item-card ${cardClass}" id="chkCard-${ci.id}">
                                    <div class="inspect-item-info">
                                        <div class="inspect-item-name">
                                            ${this.escapeHtml(ci.item_name)}
                                            ${ci.is_mandatory ? '<span style="color: #ef4444; font-weight: 900;" title="Mandatory">*</span>' : ''}
                                        </div>
                                        <div class="inspect-item-spec">${this.escapeHtml(inspectionRule.standard)}</div>
                                        ${needsMeasurement ? `<input type="number" min="${inspectionRule.min}" max="${inspectionRule.max}" step="0.01" inputmode="decimal" id="chkVal-${ci.id}" value="${this.escapeHtml(ci.measurement_value || '')}" placeholder="${inspectionRule.min}–${inspectionRule.max} ${inspectionRule.unit}" aria-label="Measured value for ${this.escapeHtml(ci.item_name)}">` : ''}
                                    </div>
                                    <div class="inspect-status-group">
                                        <button type="button" class="btn-chk-big ${isPassed ? 'active-pass' : ''}" onclick="PosApp.handleQuickSetChecklist(${ci.id}, 'pass', ${primaryJobOrder.id})">
                                            <i class="fa-solid fa-check"></i> <span>${isKm ? 'ជាប់' : 'PASS'}</span>
                                        </button>
                                        <button type="button" class="btn-chk-big ${isCaution ? 'active-caution' : ''}" onclick="PosApp.handleQuickSetChecklist(${ci.id}, 'caution', ${primaryJobOrder.id})">
                                            <i class="fa-solid fa-triangle-exclamation"></i> <span>${isKm ? 'ប្រយ័ត្ន' : 'WARN'}</span>
                                        </button>
                                        <button type="button" class="btn-chk-big ${isFailed ? 'active-fail' : ''}" onclick="PosApp.handleQuickSetChecklist(${ci.id}, 'fail', ${primaryJobOrder.id})">
                                            <i class="fa-solid fa-xmark"></i> <span>${isKm ? 'ធ្លាក់' : 'FAIL'}</span>
                                        </button>
                                    </div>
                                </div>
                            `;
                        });
                    }

                    // Completed HTML
                    let compHtml = '';
                    if (completedJobs.length === 0) {
                        compHtml = `
                            <div class="empty-state-modern">
                                <div class="empty-icon-circle slate">
                                    <i class="fa-solid fa-clock-rotate-left"></i>
                                </div>
                                <div class="empty-title">${isKm ? 'មិនទាន់មានការងារបញ្ចប់ថ្ងៃនេះទេ' : 'No Completed Jobs Today'}</div>
                                <div class="empty-desc">${isKm ? 'យានយន្តដែលបានជួសជុល និងត្រួតពិនិត្យរួចរាល់ នឹងបង្ហាញនៅទីនេះ។' : 'Finished technical jobs will be listed here.'}</div>
                            </div>
                        `;
                    } else {
                        completedJobs.forEach(cj => {
                            const sentTxt = parseInt(cj.is_mixed) === 1 
                                ? (isKm ? 'បញ្ជូនទៅកន្លែងលាង' : 'Sent to Wash')
                                : (isKm ? 'រួចរាល់សម្រាប់ប្រគល់ជូន' : 'Ready for Pickup');
                            const cName = this.escapeHtml(cj.customer_name || (isKm ? 'ភ្ញៀវទូទៅ' : 'Walk-in'));

                            compHtml += `
                                <div style="background: white; border: 1.5px solid var(--border); border-left: 5px solid #16a34a; border-radius: 10px; padding: 0.9rem 1.1rem; display: flex; justify-content: space-between; align-items: center; gap: 0.75rem;">
                                    <div>
                                        <div style="display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.25rem;">
                                            <span class="mono" style="font-weight: 900; font-size: 1.1rem; color: var(--text-main);"><i class="fa-solid fa-car mr-1"></i>${this.escapeHtml(cj.plate_number)}</span>
                                            <span style="font-size: 0.8rem; color: var(--text-muted);">#${this.escapeHtml(cj.order_number)}</span>
                                            <span class="badge" style="background: #dcfce7; color: #166534; font-size: 0.75rem; font-weight: 800; padding: 2px 8px; border-radius: 9999px;">
                                                <i class="fa-solid fa-circle-check"></i> ${sentTxt}
                                            </span>
                                        </div>
                                        <div style="font-size: 0.85rem; color: var(--text-muted);">
                                            ${this.escapeHtml(cj.service_names || 'Technical Service')} &bull; ${isKm ? 'អតិថិជន' : 'Customer'}: <strong>${cName}</strong>
                                        </div>
                                    </div>
                                    <div style="text-align: right; flex-shrink: 0;">
                                        <div style="font-size: 0.85rem; font-weight: 800; color: #16a34a;"><i class="fa-solid fa-check"></i> ${isKm ? 'រួចរាល់' : 'Done'}</div>
                                        <div style="font-size: 0.75rem; color: var(--text-muted);">${(cj.finished_at || cj.updated_at || '').substring(11, 16)}</div>
                                    </div>
                                </div>
                            `;
                        });
                    }

                    const tabQueueTxt = isKm ? 'ជួរយានយន្តរង់ចាំ' : 'Incoming Queue';
                    const tabInspectTxt = isKm ? 'ត្រួតពិនិត្យ' : 'Inspection';
                    const tabCompTxt = isKm ? 'បានបញ្ចប់' : 'Completed';

                    rightCol.innerHTML = `
                        <!-- Tab Header -->
                        <div class="right-tab-header">
                            <button type="button" class="tab-btn ${this.currentMechanicTab === 'queue' ? 'active' : ''}" id="tabBtnQueue" onclick="PosApp.switchMechanicTab('queue')">
                                <i class="fa-solid fa-list-ol"></i>
                                <span>${tabQueueTxt}</span>
                                <span class="tab-badge" id="queueBadge">${handoverCars.length}</span>
                            </button>
                            <button type="button" class="tab-btn ${this.currentMechanicTab === 'inspection' ? 'active' : ''}" id="tabBtnInspection" onclick="PosApp.switchMechanicTab('inspection')">
                                <i class="fa-solid fa-shield-halved"></i>
                                <span>${tabInspectTxt}</span>
                                <span class="tab-badge" id="inspectBadge" style="${isInspectionComplete ? 'background:#dcfce7; color:#15803d;' : ''}">
                                    ${totalChk > 0 ? `${passedChk}/${totalChk}` : '0/0'}
                                </span>
                            </button>
                            <button type="button" class="tab-btn ${this.currentMechanicTab === 'completed' ? 'active' : ''}" id="tabBtnCompleted" onclick="PosApp.switchMechanicTab('completed')">
                                <i class="fa-solid fa-clock-rotate-left"></i>
                                <span>${tabCompTxt}</span>
                                <span class="tab-badge" id="completedBadge">${completedJobs.length}</span>
                            </button>
                        </div>

                        <!-- TAB 1: WAITING QUEUE PANE -->
                        <div class="tab-pane scroll-thin" id="paneQueue" style="display: ${this.currentMechanicTab === 'queue' ? 'flex' : 'none'};">
                            ${queueHtml}
                        </div>

                        <!-- TAB 2: SAFETY INSPECTION PANE -->
                        <div class="tab-pane scroll-thin" id="paneInspection" style="display: ${this.currentMechanicTab === 'inspection' ? 'flex' : 'none'};">
                            ${chkHtml}
                        </div>

                        <!-- TAB 3: COMPLETED PANE -->
                        <div class="tab-pane scroll-thin" id="paneCompleted" style="display: ${this.currentMechanicTab === 'completed' ? 'flex' : 'none'};">
                            ${compHtml}
                        </div>
                    `;
                }
            }
        } catch (e) {
            console.warn('Technical screen fetch error:', e);
            if (liftCol) {
                liftCol.innerHTML = `<div style="text-align: center; padding: 2rem; color: var(--danger);">${isKm ? 'មិនអាចទាញយកទិន្នន័យការងារបច្ចេកទេសបានទេ។ សូមពិនិត្យការតភ្ជាប់អ៊ីនធឺណិត។' : 'Failed to load technical jobs. Please check connection.'}</div>`;
            }
        }
    }

    // Technical Action Handlers
    static async handleReceiveFromWash(orderId, plate) {
        try {
            const res = await PosApi.receiveFromWash(orderId);
            if (res && res.success) {
                this.showToastNotice(`Car ${plate} received into ${res.bay_name || 'Tech Bay'}. Technical job started!`, 'success');
                this.playChimeSound();
                await this.renderMechanicScreen();
            } else {
                this.showAppAlert(res?.message || 'Failed to receive vehicle from wash');
            }
        } catch (e) {
            this.showAppAlert(e.data?.message || e.message || 'Failed to receive car');
        }
    }

    static async handleStartTechTask(taskId) {
        try {
            const res = await PosApi.startTechTask(taskId);
            if (res && res.success) {
                this.showToastNotice('Task started in lane', 'success');
                await this.renderMechanicScreen();
            } else {
                this.showAppAlert(res?.message || 'Could not start task');
            }
        } catch (e) {
            this.showAppAlert(e.data?.message || e.message || 'Error starting task');
        }
    }

    static async handleFinishTechTask(taskId) {
        const task = this.currentTechData?.active_jobs
            ?.flatMap(job => job.tasks || [])
            .find(item => parseInt(item.id, 10) === parseInt(taskId, 10));
        let actualOil = null;
        let oilProductId = null;
        if (task?.task_type === 'oil_change') {
            const enteredOil = parseFloat(document.getElementById('oilVolInput')?.value || '');
            if (!Number.isFinite(enteredOil) || enteredOil <= 0) {
                this.showAppAlert('Enter the actual oil volume used before finishing this task.');
                return;
            }
            oilProductId = parseInt(document.getElementById('oilProductSelect')?.value || '0', 10);
            if (!oilProductId) {
                this.showAppAlert('Select the engine oil product used for this service.');
                return;
            }
            actualOil = enteredOil;
        }
        try {
            const res = await PosApi.finishTechTask(taskId, actualOil, oilProductId);
            if (res && res.success) {
                this.showToastNotice('Task completed in lane', 'success');
                await this.renderMechanicScreen();
            } else {
                this.showAppAlert(res?.message || 'Could not finish task');
            }
        } catch (e) {
            this.showAppAlert(e.data?.message || e.message || 'Error finishing task');
        }
    }

    static async handleQuickSetChecklist(itemId, status, orderId) {
        const valInput = document.getElementById(`chkVal-${itemId}`);
        const measVal = valInput ? valInput.value.trim() : '';
        if (valInput && ['caution', 'fail'].includes(status) && !measVal) {
            this.showAppAlert('Enter the measured value before saving this inspection result.');
            return;
        }
        if (valInput && ['caution', 'fail'].includes(status) && measVal) {
            const value = Number(measVal);
            const min = Number(valInput.min);
            const max = Number(valInput.max);
            if (!Number.isFinite(value) || value < min || value > max) {
                this.showAppAlert(`Enter a value from ${min} to ${max} ${valInput.placeholder.split(' ').pop()}.`);
                return;
            }
        }
        let notes = '';
        if (status === 'caution' || status === 'fail') {
            notes = (window.prompt(`Add a short note for this ${status === 'caution' ? 'Warn' : 'Fail'} finding:`) || '').trim();
            if (!notes) {
                this.showAppAlert('A short note is required for Warn and Fail findings.');
                return;
            }
            if (notes.length > 255) {
                this.showAppAlert('Keep the inspection note to 255 characters or fewer.');
                return;
            }
        }

        try {
            const res = await PosApi.updateChecklistItem(itemId, status, measVal, notes);
            if (res && res.success) {
                this.showToastNotice(`Inspection item: ${status.toUpperCase()} (Saved)`, 'success');
                await this.renderMechanicScreen();
            } else {
                this.showAppAlert(res?.message || 'Could not update checklist item');
            }
        } catch (e) {
            this.showAppAlert(e.data?.message || e.message || 'Failed to update checklist');
        }
    }

    static async handleQuickPassAllChecklist(orderId) {
        this.showAppAlert('Bulk inspection approval is disabled. Record each result from the actual inspection.');
    }

    static async handleUpdateChecklistMeasurement(itemId, value, orderId) {
        const card = document.getElementById(`chkCard-${itemId}`);
        const activeBtn = card?.querySelector('.btn-chk-status.active-pass, .btn-chk-status.active-caution, .btn-chk-status.active-fail');
        const status = activeBtn ? activeBtn.textContent.trim().toLowerCase() : 'pass';
        try {
            await PosApi.updateChecklistItem(itemId, status, (value || '').trim(), '');
            this.showToastNotice('Measurement saved', 'info');
        } catch (e) {
            console.warn('Measurement update error:', e);
        }
    }

    static setChecklistStatus(itemId, status) {
        this.handleQuickSetChecklist(itemId, status, 0);
    }

    static async handleSaveChecklistItem(itemId) {
        const card = document.getElementById(`chkCard-${itemId}`);
        const valInput = document.getElementById(`chkVal-${itemId}`);
        const measVal = valInput ? valInput.value.trim() : '';

        // Read active status button
        let status = card?.getAttribute('data-status') || 'pass';
        const activeBtn = card?.querySelector('.btn-chk-status.active-pass, .btn-chk-status.active-caution, .btn-chk-status.active-fail');
        if (activeBtn) {
            status = activeBtn.textContent.toLowerCase();
        }
        if (valInput && ['caution', 'fail'].includes(status) && !measVal) {
            this.showAppAlert('Enter the measured value before saving this inspection result.');
            return;
        }

        try {
            let notes = '';
            if (status === 'caution' || status === 'fail') {
                notes = (window.prompt(`Add a short note for this ${status === 'caution' ? 'Warn' : 'Fail'} finding:`) || '').trim();
                if (!notes) {
                    this.showAppAlert('A short note is required for Warn and Fail findings.');
                    return;
                }
            }
            const res = await PosApi.updateChecklistItem(itemId, status, measVal, notes);
            if (res && res.success) {
                this.showToastNotice('Checklist item saved successfully!', 'success');
                await this.renderMechanicScreen();
            } else {
                this.showAppAlert(res?.message || 'Could not save checklist item');
            }
        } catch (e) {
            this.showAppAlert(e.data?.message || e.message || 'Failed to save checklist');
        }
    }

    // Request Parts Modal
    static openRequestPartsModal(orderId, plate) {
        const modal = document.getElementById('modalRequestParts');
        if (!modal) return;

        document.getElementById('partsReqOrderId').value = orderId;
        const job = this.currentTechData?.active_jobs?.find(item => Number(item.order?.id) === Number(orderId));
        const jobTasks = (job?.tasks || []).filter(task => !['completed', 'cancelled'].includes(String(task.status || '').toLowerCase()));
        const currentTask = jobTasks.find(task => String(task.status || '').toLowerCase() === 'in_progress') || jobTasks[0] || null;
        document.getElementById('partsReqTaskId').value = currentTask?.id || '';
        document.getElementById('partsReqPlate').textContent = plate;
        document.getElementById('partsReqNotes').value = '';

        const select = document.getElementById('partsReqProductSelect');
        if (select) {
            const prods = this.currentTechData?.available_parts || [];
            const recommended = [...(job?.recommended_parts || [])];
            const normalizeServiceName = value => String(value || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
            const taskTitle = normalizeServiceName(currentTask?.title || '');
            const jobNames = [currentTask?.title, job?.order?.service_names, job?.order?.service_name]
                .filter(Boolean)
                .flatMap(value => String(value).split(','))
                .map(value => ({ raw: value.trim(), normalized: normalizeServiceName(value) }))
                .filter(value => value.normalized);
            // Some catalog jobs (for example an oil product sold directly on the order)
            // do not have a service-to-part mapping. If the active task names a stocked
            // part directly, include that exact catalog item in the recommended group.
            const taskNamedParts = prods.filter(part => {
                const partName = normalizeServiceName(part.name_en || '');
                if (!partName || !jobNames.length) return false;
                const isEngineOilTask = String(currentTask?.task_type || '').toLowerCase() === 'oil_change'
                    || /\b(oil change|engine oil)\b/.test(taskTitle);
                if (isEngineOilTask && String(part.category || '').toLowerCase() !== 'engine_oil') return false;
                return jobNames.some(name => name.normalized === partName
                    || name.normalized.includes(partName)
                    || (partName.length >= 12 && partName.includes(name.normalized)));
            });
            taskNamedParts.forEach(part => {
                if (recommended.some(item => String(item.product_id) === String(part.id))) return;
                const matchedName = jobNames.find(name => {
                    const partName = normalizeServiceName(part.name_en || '');
                    return name.normalized === partName || name.normalized.includes(partName)
                        || (partName.length >= 12 && partName.includes(name.normalized));
                });
                recommended.push({
                    ...part,
                    product_id: part.id,
                    usual_qty: 1,
                    service_usages: [{ service_name: matchedName?.raw || currentTask?.title || '', usual_qty: 1 }]
                });
            });
            const getTaskUsualQty = part => (part.service_usages || [])
                .filter(usage => {
                    const name = normalizeServiceName(usage.service_name);
                    return taskTitle && name && (name.includes(taskTitle) || taskTitle.includes(name));
                })
                .reduce((sum, usage) => sum + Number(usage.usual_qty || 0), 0);
            const taskMatchesRecommendation = part => {
                const names = (part.service_usages || []).map(usage => normalizeServiceName(usage.service_name)).filter(Boolean);
                if (jobNames.some(jobName => names.some(name => name === jobName.normalized || name.includes(jobName.normalized) || jobName.normalized.includes(name)))) return true;
                if (currentTask?.task_type === 'oil_change') return String(part.category || '').toLowerCase() === 'engine_oil';
                return false;
            };
            const rankedRecommended = [...recommended].sort((a, b) => Number(taskMatchesRecommendation(b)) - Number(taskMatchesRecommendation(a)));
            const recommendedIds = new Set(rankedRecommended.map(part => String(part.product_id)));
            const stockText = (part, usualQty = 0) => {
                const stock = Number(part.stock_qty || 0);
                const lowStockLimit = Math.max(0, Number(part.min_stock_alert || 0));
                const unit = part.unit ? ` ${this.escapeHtml(part.unit)}` : '';
                const warning = stock <= 0 ? ` \u00b7 \u26a0 Out of stock` : ((stock <= lowStockLimit || (usualQty > 0 && stock < usualQty)) ? ` \u00b7 \u26a0 Low stock` : '');
                return `Stock ${stock}${unit}${warning}`;
            };
            const optionHtml = (part, isRecommended) => {
                const taskQty = isRecommended ? getTaskUsualQty(part) : 0;
                const usualQty = isRecommended ? Math.max(1, Number(taskQty || part.usual_qty || 1)) : 0;
                const productId = isRecommended ? part.product_id : part.id;
                const lowText = stockText(part, usualQty);
                return `<option value="${Number(productId)}" ${isRecommended ? `data-usual-qty="${usualQty}"` : ''}>${this.escapeHtml(part.name_en || '')} \u00b7 ${lowText}</option>`;
            };
            let optHtml = '<option value="">-- Choose Spare Part / Oil --</option>';
            if (rankedRecommended.length) {
                optHtml += `<optgroup label="Parts for this job">${rankedRecommended.map(part => optionHtml(part, true)).join('')}</optgroup>`;
            }
            const otherParts = prods.filter(part => !recommendedIds.has(String(part.id)));
            optHtml += `<optgroup label="Other parts">${otherParts.map(part => optionHtml(part, false)).join('')}</optgroup>`;
            select.innerHTML = optHtml;
            const preferredPart = rankedRecommended.find(taskMatchesRecommendation) || null;
            select.value = preferredPart ? String(preferredPart.product_id) : '';
            select.onchange = () => this.updatePartsRequestQuantityFromSelection();
        }
        this.updatePartsRequestQuantityFromSelection();
        modal.classList.add('open');
    }

    static updatePartsRequestQuantityFromSelection() {
        const select = document.getElementById('partsReqProductSelect');
        const qtyInput = document.getElementById('partsReqQty');
        if (!qtyInput) return;
        const selected = select?.selectedOptions?.[0];
        qtyInput.value = selected?.dataset?.usualQty || '1';
    }

    static async handleSubmitRequestParts() {
        const orderId = parseInt(document.getElementById('partsReqOrderId')?.value || 0);
        const productId = parseInt(document.getElementById('partsReqProductSelect')?.value || 0);
        const qty = parseInt(document.getElementById('partsReqQty')?.value || 1);
        const notes = document.getElementById('partsReqNotes')?.value.trim() || '';

        if (!productId) {
            alert('Please select a spare part or oil product');
            return;
        }
        if (qty <= 0) {
            alert('Quantity must be at least 1');
            return;
        }

        try {
            const taskId = parseInt(document.getElementById('partsReqTaskId')?.value || 0, 10) || null;
            const res = await PosApi.requestParts(orderId, productId, qty, notes, taskId);
            if (res && res.success) {
                document.getElementById('modalRequestParts')?.classList.remove('open');
                this.showToastNotice(`Requested ${qty}x ${res.product_name}. Status: Waiting for Parts`, 'info');
                this.playChimeSound();
                await this.renderMechanicScreen();
            } else {
                this.showAppAlert(res?.message || 'Could not submit parts request');
            }
        } catch (e) {
            this.showAppAlert(e.data?.message || e.message || 'Error requesting parts');
        }
    }

    static async handleFinishTechJob(orderId, plate) {
        const jobData = this.currentTechData?.active_jobs?.find(j => parseInt(j.order?.id) === parseInt(orderId));
        if (jobData?.order?.status === 'finished' || jobData?.order?.repair_status === 'finished') {
            this.showToastNotice('This job has already been completed!', 'info');
            await this.renderMechanicScreen();
            return;
        }
        const pendingTasks = (jobData?.tasks || []).filter(task =>
            !['completed', 'cancelled'].includes(String(task.status || '').toLowerCase())
            && ['oil_change', 'repair', 'inspection'].includes(String(task.task_type || '').toLowerCase())
        );
        if (pendingTasks.length) {
            const taskNames = pendingTasks.map(task => task.title || 'Technical task');
            this.showAppAlert(`Complete the remaining ordered task(s) before closing this job: ${taskNames.join(', ')}. Tap a waiting task once to start it, then tap its highlighted tile to finish it.`);
            document.querySelector('.btn-stage-tile.is-active, .btn-stage-tile.is-pending')
                ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            return;
        }
        const pendingParts = (jobData?.parts_requests || []).filter(request => request.status === 'pending');
        if (pendingParts.length && !confirm(
            `${pendingParts.length} parts request(s) are waiting for Stock Control approval. Finishing this job will leave them pending. Continue?`
        )) return;
        try {
            const result = await PosApi.finishTechJob(orderId, 0);
            if (!result?.success) {
                this.showAppAlert(result?.message || result?.error || 'Could not finish the technical job.');
                return;
            }
            this.showToastNotice(
                result.is_handshake
                    ? 'Technical service finished. Vehicle has joined the Wash Queue.'
                    : `Technical job for ${plate || 'vehicle'} is complete.`,
                result.is_handshake ? 'info' : 'success'
            );
            this.playChimeSound();
            await this.fetchBaysAndQueue(true);
            await this.renderMechanicScreen();
            if (document.getElementById('queueGrid')) await this.renderJobQueue();
        } catch (error) {
            this.showAppAlert(error?.data?.message || error?.message || 'Could not finish the technical job.');
        }
    }

    // ========================================================
    // EDIT REPAIR NOTES MODAL (Requirement 3, 13)
    // ========================================================
    static currentEditNotesTarget = null;

    static openEditRepairNotesModal(orderId, orderNumber, plate, currentNotes) {
        this.currentEditNotesTarget = { orderId, orderNumber, plate };
        document.getElementById('editNotesOrderNum').textContent = `#${orderNumber}`;
        document.getElementById('editNotesPlate').textContent = plate;
        document.getElementById('editNotesTextarea').value = currentNotes || '';
        document.getElementById('modalEditRepairNotes')?.classList.add('open');
    }

    static async handleSaveRepairNotesModal() {
        if (!this.currentEditNotesTarget) return;

        const btn = document.getElementById('btnSaveRepairNotesModal');
        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Saving...`;

        const notes = document.getElementById('editNotesTextarea')?.value.trim() || '';

        try {
            const res = await PosApi.saveRepairNote(
                this.currentEditNotesTarget.orderId,
                this.currentEditNotesTarget.orderNumber,
                notes
            );

            if (res.success) {
                document.getElementById('modalEditRepairNotes')?.classList.remove('open');
                alert('Repair notes saved successfully!');
                const user = PosStorage.getUser();
                if (user?.role === 'mechanic') {
                    this.renderMechanicScreen();
                } else {
                    this.renderJobQueue();
                }
            } else {
                alert(res.message || 'Failed to save notes');
            }
        } catch (e) {
            alert(e.message || 'Error saving repair notes');
        } finally {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-check"></i> <span data-i18n="saveNotes">រក្សាទុកចំណាំ (Save)</span>`;
        }
    }

    // ========================================================
    // PENDING OFFLINE ORDERS MODAL (Requirement 12)
    // ========================================================
    static openPendingOrdersModal() {
        const modal = document.getElementById('modalPendingOrders');
        const container = document.getElementById('pendingOrdersList');
        if (!modal || !container) return;

        const queue = PosStorage.getPendingOrders();
        if (queue.length === 0) {
            container.innerHTML = `<div style="text-align: center; padding: 2rem; color: var(--text-muted);"><i class="fa-solid fa-circle-check fa-2x" style="color: var(--success); margin-bottom: 0.5rem;"></i><p style="font-weight: 700; margin: 0;">All orders are synchronized with the back office. No pending offline orders!</p></div>`;
            container.onclick = null;
        } else {
            let html = '';
            queue.forEach(ord => {
                const reason = ord.failure_reason || 'Network offline / connection timeout';
                const time = (ord.failed_at || ord.created_at || '').substring(11, 16);
                const retryCount = ord.retry_count || 0;

                html += `
                    <div style="background: white; border: 1.5px solid var(--border); border-left: 4px solid #ea580c; border-radius: var(--radius-md); padding: 0.75rem 1rem;">
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.35rem;">
                            <div>
                                <span style="font-weight: 800; font-size: 1rem; color: var(--text-main);">${this.escapeHtml(ord.plate_number)}</span>
                                <span style="font-size: 0.8rem; color: var(--text-muted); margin-left: 6px;">#${this.escapeHtml(ord.order_number || 'PENDING')}</span>
                            </div>
                            <span style="font-weight: 900; color: var(--primary); font-size: 1.1rem;">$${parseFloat(ord.total_usd || 0).toFixed(2)}</span>
                        </div>
                        <div style="font-size: 0.82rem; color: var(--text-muted); margin-bottom: 0.4rem;">
                            Customer: <strong>${this.escapeHtml(ord.customer_name || 'Walk-in')}</strong> • ${ord.items?.length || 1} items • Time: ${time} (Retries: ${retryCount})
                        </div>
                        <div style="background: #fff7ed; border: 1px solid #fed7aa; padding: 0.4rem 0.6rem; border-radius: 4px; font-size: 0.78rem; color: #9a3412; margin-bottom: 0.5rem;">
                            <i class="fa-solid fa-triangle-exclamation"></i> <strong>Reason:</strong> ${this.escapeHtml(reason)}
                        </div>
                        <div style="text-align: right;">
                            <button type="button" class="btn btn-outline btn-sm btn-retry-pending" data-idempotency-key="${this.escapeHtml(ord.idempotency_key)}">
                                <i class="fa-solid fa-rotate"></i> Try Now
                            </button>
                        </div>
                    </div>
                `;
            });
            container.innerHTML = html;
            container.onclick = (e) => {
                const btn = e.target.closest('.btn-retry-pending');
                if (btn && btn.dataset.idempotencyKey) {
                    PosApp.retrySinglePendingOrder(btn.dataset.idempotencyKey);
                }
            };
        }

        modal.classList.add('open');
    }

    static async retrySinglePendingOrder(idempotencyKey) {
        const queue = PosStorage.getPendingOrders();
        const ord = queue.find(o => o.idempotency_key === idempotencyKey);
        if (!ord) return;

        try {
            const res = await PosApi.createOrder(ord, ord.idempotency_key);
            if (res.success || res.is_duplicate) {
                PosStorage.removePendingOrder(ord.idempotency_key);

                // Server-confirmed canonical order details
                const serverOrder = res.order || {};
                const confirmedOrderId = serverOrder.id || res.order_id || 0;
                const confirmedOrderNumber = serverOrder.order_number || res.order_number || '';
                const paymentStatus = (serverOrder.payment_status || ord.payment_status || '').toLowerCase();

                // Validate details match local order
                const orderIdMatch = (!ord.id || !confirmedOrderId || ord.id === confirmedOrderId);
                const orderNumberMatch = (!ord.order_number || !confirmedOrderNumber || ord.order_number.startsWith('ORD-OFFLINE-') || ord.order_number === confirmedOrderNumber);

                if (orderIdMatch && orderNumberMatch) {
                    const updatedOrderRecord = {
                        ...ord,
                        ...(res.order || {}),
                        id: confirmedOrderId || ord.id,
                        order_number: confirmedOrderNumber || ord.order_number,
                        synced: true
                    };
                    PosStorage.addSyncedOrder(updatedOrderRecord);

                    if (this.currentReceiptOrder && this.currentReceiptOrder.idempotency_key === ord.idempotency_key) {
                        this.currentReceiptOrder.id = confirmedOrderId || this.currentReceiptOrder.id;
                        this.currentReceiptOrder.order_number = confirmedOrderNumber || this.currentReceiptOrder.order_number;
                        this.currentReceiptOrder.synced = true;
                    }
                    if (this.lastCompletedOrder && this.lastCompletedOrder.idempotency_key === ord.idempotency_key) {
                        this.lastCompletedOrder.id = confirmedOrderId || this.lastCompletedOrder.id;
                        this.lastCompletedOrder.order_number = confirmedOrderNumber || this.lastCompletedOrder.order_number;
                        this.lastCompletedOrder.synced = true;
                    }

                    // Acknowledge receipt only for paid orders
                    if (paymentStatus === 'paid' && (confirmedOrderId || confirmedOrderNumber)) {
                        await this.sendReceiptAcknowledgement(confirmedOrderId, confirmedOrderNumber);
                    }
                } else {
                    console.warn(`Order details mismatch on retry for ${ord.idempotency_key}: local (#${ord.order_number}) vs server (#${confirmedOrderNumber})`);
                }

                this.updatePendingSyncBadge();
                this.openPendingOrdersModal();
                alert(`Order ${ord.plate_number} sent successfully to back office!`);
                this.renderJobQueue();
            } else {
                PosStorage.updatePendingOrderFailure(ord.idempotency_key, res.message || 'Server rejected order');
                this.openPendingOrdersModal();
                alert(res.message || 'Sync failed');
            }
        } catch (e) {
            PosStorage.updatePendingOrderFailure(ord.idempotency_key, e.message || 'Connection failed');
            this.openPendingOrdersModal();
            alert('Could not connect to back office: ' + e.message);
        }
    }

    // ========================================================
    // OFFLINE IDEMPOTENT SYNC ENGINE
    // ========================================================
    static _isSyncingPendingOrders = false;
    static async syncPendingOrdersNow() {
        if (this._isSyncingPendingOrders) {
            console.log('syncPendingOrdersNow already in progress, skipping concurrent run.');
            return;
        }
        this._isSyncingPendingOrders = true;
        try {
            const queue = PosStorage.getPendingOrders();
            const statusQueue = PosStorage.getOfflineStatusQueue();
            const ackQueue = PosStorage.getPendingReceiptAcks();
            if (queue.length === 0 && statusQueue.length === 0 && ackQueue.length === 0) return;

            if (queue.length > 0) {
                console.log(`Syncing ${queue.length} pending offline orders to back office...`);
                const badge = document.getElementById('syncBadge');
                if (badge) {
                    badge.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Syncing...`;
                }

                let syncedCount = 0;
                for (const order of queue) {
                    try {
                        const res = await PosApi.createOrder(order, order.idempotency_key);
                        if (res.success || res.is_duplicate) {
                            PosStorage.removePendingOrder(order.idempotency_key);
                            syncedCount++;

                            // Server-confirmed canonical order details
                            const serverOrder = res.order || {};
                            const confirmedOrderId = serverOrder.id || res.order_id || 0;
                            const confirmedOrderNumber = serverOrder.order_number || res.order_number || '';
                            const paymentStatus = (serverOrder.payment_status || order.payment_status || '').toLowerCase();

                            // Validate details match local order
                            const orderIdMatch = (!order.id || !confirmedOrderId || order.id === confirmedOrderId);
                            const orderNumberMatch = (!order.order_number || !confirmedOrderNumber || order.order_number.startsWith('ORD-OFFLINE-') || order.order_number === confirmedOrderNumber);

                            if (orderIdMatch && orderNumberMatch) {
                                const updatedOrderRecord = {
                                    ...order,
                                    ...(res.order || {}),
                                    id: confirmedOrderId || order.id,
                                    order_number: confirmedOrderNumber || order.order_number,
                                    synced: true
                                };
                                PosStorage.addSyncedOrder(updatedOrderRecord);

                                if (this.currentReceiptOrder && this.currentReceiptOrder.idempotency_key === order.idempotency_key) {
                                    this.currentReceiptOrder.id = confirmedOrderId || this.currentReceiptOrder.id;
                                    this.currentReceiptOrder.order_number = confirmedOrderNumber || this.currentReceiptOrder.order_number;
                                    this.currentReceiptOrder.synced = true;
                                }
                                if (this.lastCompletedOrder && this.lastCompletedOrder.idempotency_key === order.idempotency_key) {
                                    this.lastCompletedOrder.id = confirmedOrderId || this.lastCompletedOrder.id;
                                    this.lastCompletedOrder.order_number = confirmedOrderNumber || this.lastCompletedOrder.order_number;
                                    this.lastCompletedOrder.synced = true;
                                }

                                // Acknowledge receipt only for paid orders
                                if (paymentStatus === 'paid' && (confirmedOrderId || confirmedOrderNumber)) {
                                    await this.sendReceiptAcknowledgement(confirmedOrderId, confirmedOrderNumber);
                                }
                            } else {
                                console.warn(`Order details mismatch on sync for ${order.idempotency_key}: local (#${order.order_number}) vs server (#${confirmedOrderNumber})`);
                            }
                        } else {
                            PosStorage.updatePendingOrderFailure(order.idempotency_key, res.message || 'Server rejected');
                        }
                    } catch (err) {
                        PosStorage.updatePendingOrderFailure(order.idempotency_key, err.message || 'Network timeout');
                        console.warn(`Could not sync order ${order.idempotency_key}:`, err);
                        break; // Stop loop if server connection failed
                    }
                }

                this.updatePendingSyncBadge();
                if (syncedCount > 0) {
                    console.log(`Successfully synced ${syncedCount} orders.`);
                    this.renderJobQueue();
                }
            }

            // Requirement 7: Sync pending offline status changes
            const currentStatusQueue = PosStorage.getOfflineStatusQueue();
            if (currentStatusQueue.length > 0) {
                for (const item of currentStatusQueue) {
                    try {
                        const res = await PosApi.syncOrderStatus(0, item.orderNumber, item.status);
                        if (res && res.success) {
                            PosStorage.removeOfflineStatusChange(item.orderNumber);
                        }
                    } catch (e) {
                        console.warn(`Could not sync status change for ${item.orderNumber}:`, e);
                        break;
                    }
                }
            }

            // Sync pending offline electronic receipt acknowledgements
            const currentAckQueue = PosStorage.getPendingReceiptAcks();
            if (currentAckQueue.length > 0) {
                for (const item of currentAckQueue) {
                    try {
                        const res = await PosApi.ackReceiptIssued(item.order_id, item.order_number);
                        if (res && res.success) {
                            PosStorage.removePendingReceiptAck(item.order_number, item.order_id);
                        }
                    } catch (e) {
                        console.warn(`Could not sync receipt ack for ${item.order_number}:`, e);
                        // Permanent errors (unpaid or not found) should be unqueued to prevent endless retry
                        if (e.status === 400 || e.status === 402 || e.status === 404 || e.code === 'PAYMENT_REQUIRED' || e.code === 'ORDER_NOT_FOUND') {
                            PosStorage.removePendingReceiptAck(item.order_number, item.order_id);
                        } else {
                            break;
                        }
                    }
                }
            }

            // If pending modal is currently open, refresh its content
            if (document.getElementById('modalPendingOrders')?.classList.contains('open')) {
                this.openPendingOrdersModal();
            }
        } finally {
            this._isSyncingPendingOrders = false;
        }
    }

    // ========================================================
    // SETTINGS MODAL & THERMAL PRINTER CONFIG
    // ========================================================
    static lastFailedPrintOrder = null;
    static currentReceiptOrder = null;

    static loadSettingsForm() {
        const config = PosConfig.get();
        const urlEl = document.getElementById('cfgBackofficeUrl');
        const uidEl = document.getElementById('cfgDeviceUid');
        const keyEl = document.getElementById('cfgDeviceKey');
        const rateEl = document.getElementById('cfgExchangeRate');

        if (urlEl) urlEl.value = config.backofficeUrl || '';
        if (uidEl) uidEl.value = config.deviceUid || '';
        if (keyEl) keyEl.value = config.deviceKey || '';
        if (rateEl) rateEl.value = this.getExchangeRate();

        const base = (config.backofficeUrl || '').replace(/\/+$/, '');
        const boTarget = base ? `${base}/index.php` : '../index.php';
        const link1 = document.getElementById('btnBackofficeLink');
        if (link1) link1.href = boTarget;
        const link2 = document.getElementById('menuItemBackoffice');
        if (link2) link2.href = boTarget;
        const link3 = document.getElementById('btnHeaderBackoffice');
        if (link3) link3.href = boTarget;

        const idleEl = document.getElementById('cfgIdleTimeout');
        if (idleEl) idleEl.value = (config.idleTimeoutMinutes !== undefined) ? String(config.idleTimeoutMinutes) : '5';

        // Load Printer configuration fields
        const directEl = document.getElementById('cfgPrinterDirect');
        const typeEl = document.getElementById('cfgPrinterType');
        const ipEl = document.getElementById('cfgPrinterIp');
        const portEl = document.getElementById('cfgPrinterPort');
        const cutEl = document.getElementById('cfgPrinterAutoCut');
        const drawerEl = document.getElementById('cfgPrinterOpenDrawer');
        const washerEl = document.getElementById('cfgPrinterWasherCopy');
        const fallbackEl = document.getElementById('cfgPrinterFallback');

        if (directEl) directEl.checked = !!config.printerDirectEnabled;
        if (typeEl) typeEl.value = config.printerType || 'network';
        if (ipEl) ipEl.value = config.printerIp || '192.168.1.200';
        if (portEl) portEl.value = config.printerPort || 9100;
        if (cutEl) cutEl.checked = config.printerAutoCut !== false;
        if (drawerEl) drawerEl.checked = config.printerOpenDrawer !== false;
        if (washerEl) washerEl.checked = !!config.printerWasherCopy;
        if (fallbackEl) fallbackEl.checked = config.printerFallbackWindow !== false;

        // Load Show Pictures preference
        const picEl = document.getElementById('cfgShowPictures');
        const staffId = this.currentUser?.id || this.currentUser?.username;
        if (picEl) picEl.checked = PosStorage.getShowPictures(staffId);

        // Load Dark Theme preference
        const darkEl = document.getElementById('cfgDarkTheme');
        if (darkEl) darkEl.checked = (PosStorage.getTheme() === 'dark');

        // Update Layout preference preview UI
        this.updateLayoutSettingsUI();

        // Toggle network IP/Port group based on connection type
        const netGroup = document.getElementById('cfgPrinterNetworkGroup');
        if (netGroup) {
            netGroup.style.display = (typeEl?.value === 'usb') ? 'none' : 'block';
        }

        // Clear test print feedback
        const testResBox = document.getElementById('printerTestResult');
        if (testResBox) testResBox.style.display = 'none';
    }

    static async handleTestConnection() {
        const btn = document.getElementById('btnTestConnection');
        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Checking...`;
        this.clearAlert('settingsAlert');

        const testUrl = document.getElementById('cfgBackofficeUrl')?.value.trim();
        const testUid = document.getElementById('cfgDeviceUid')?.value.trim();
        const testKey = document.getElementById('cfgDeviceKey')?.value.trim();

        if (!testUrl || !testKey) {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-tower-broadcast"></i> Test Link`;
            this.showAlert(
                'settingsAlert',
                {
                    type: 'danger',
                    title: 'Connection Failed:',
                    message: 'Please enter both the Back Office Address (URL) and Device API Key before testing.'
                }
            );
            return;
        }

        if (!testKey.startsWith('pos_sec_')) {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-tower-broadcast"></i> Test Link`;
            this.showAlert(
                'settingsAlert',
                {
                    type: 'danger',
                    title: 'Connection Failed:',
                    message: 'This is not a device key. The real key is shown only once when the device is created or its key is regenerated.'
                }
            );
            return;
        }

        try {
            const res = await PosApi.testConnection({
                backofficeUrl: testUrl,
                deviceUid: testUid,
                deviceKey: testKey
            });

            if (res.success) {
                // Connection works! Clear green message
                PosStorage.setItem('carwash_pos_has_connected', 'true');
                this.setOnlineStatus(true);

                const devName = res.device?.name || testUid || 'POS Terminal';
                this.showAlert(
                    'settingsAlert',
                    {
                        type: 'success',
                        title: 'Connection Successful!',
                        message: `Successfully linked to Back Office at ${testUrl}. Approved Device: ${devName} (Status: Active).`
                    }
                );
            } else {
                // Connection failed! Clear red message with reason
                this.setOnlineStatus(false);
                this.showAlert(
                    'settingsAlert',
                    {
                        type: 'danger',
                        title: 'Connection Failed:',
                        message: res.error || 'Server rejected connection.'
                    }
                );
            }
        } catch (e) {
            this.setOnlineStatus(false);
            this.showAlert(
                'settingsAlert',
                {
                    type: 'danger',
                    title: 'Connection Failed:',
                    message: e.message || 'Unable to connect to server.'
                }
            );
        } finally {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-tower-broadcast"></i> Test Link`;
        }
    }

    static async handleTestPrinter() {
        const btn = document.getElementById('btnTestPrinter');
        const resultBox = document.getElementById('printerTestResult');
        if (!btn || !resultBox) return;

        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Printing Test...`;
        resultBox.style.display = 'none';

        // Temporarily persist input fields for test run
        const tempPrinterType = document.getElementById('cfgPrinterType')?.value || 'network';
        const tempPrinterIp = document.getElementById('cfgPrinterIp')?.value.trim() || '192.168.1.200';
        const tempPrinterPort = parseInt(document.getElementById('cfgPrinterPort')?.value) || 9100;
        const tempAutoCut = document.getElementById('cfgPrinterAutoCut')?.checked ?? true;
        const tempOpenDrawer = document.getElementById('cfgPrinterOpenDrawer')?.checked ?? true;

        PosConfig.save({
            printerType: tempPrinterType,
            printerIp: tempPrinterIp,
            printerPort: tempPrinterPort,
            printerAutoCut: tempAutoCut,
            printerOpenDrawer: tempOpenDrawer
        });

        try {
            const res = await PosThermalPrinter.testPrint();
            resultBox.style.display = 'flex';
            resultBox.style.alignItems = 'flex-start';
            resultBox.style.gap = '8px';
            resultBox.textContent = '';
            if (res.success) {
                resultBox.className = 'alert alert-success';
                const icon = document.createElement('i');
                icon.className = 'fa-solid fa-circle-check';
                icon.style.color = '#16a34a';
                icon.style.fontSize = '1.2rem';
                icon.style.marginTop = '2px';
                resultBox.appendChild(icon);

                const div = document.createElement('div');
                const strong = document.createElement('strong');
                strong.textContent = 'តេស្តព្រីនបានជោគជ័យ (Test Print Success)!';
                div.appendChild(strong);
                div.appendChild(document.createElement('br'));
                const desc = document.createElement('span');
                desc.textContent = `បានបញ្ជូនសំណៅតេស្តទៅកាន់ម៉ាស៊ីនព្រីន ${tempPrinterIp}:${tempPrinterPort} (${tempPrinterType.toUpperCase()})។ វិក្កយបត្របានចេញ និងកាត់ក្រដាសដោយជោគជ័យ។`;
                div.appendChild(desc);
                resultBox.appendChild(div);
            } else {
                resultBox.className = 'alert alert-danger';
                const icon = document.createElement('i');
                icon.className = 'fa-solid fa-circle-xmark';
                icon.style.color = '#dc2626';
                icon.style.fontSize = '1.2rem';
                icon.style.marginTop = '2px';
                resultBox.appendChild(icon);

                const div = document.createElement('div');
                const strong = document.createElement('strong');
                strong.textContent = 'ម៉ាស៊ីនព្រីនមិនអាចទាក់ទងបាន (Printer Unreachable):';
                div.appendChild(strong);
                div.appendChild(document.createElement('br'));
                const errSpan = document.createElement('span');
                errSpan.textContent = res.error || 'Connection failed: Please check printer power cable, network cable / IP address.';
                div.appendChild(errSpan);
                resultBox.appendChild(div);
            }
        } catch (err) {
            resultBox.style.display = 'flex';
            resultBox.style.alignItems = 'flex-start';
            resultBox.style.gap = '8px';
            resultBox.textContent = '';
            resultBox.className = 'alert alert-danger';
            const icon = document.createElement('i');
            icon.className = 'fa-solid fa-circle-xmark';
            icon.style.color = '#dc2626';
            icon.style.fontSize = '1.2rem';
            icon.style.marginTop = '2px';
            resultBox.appendChild(icon);

            const div = document.createElement('div');
            const strong = document.createElement('strong');
            strong.textContent = 'បរាជ័យក្នុងការតេស្ត (Test Print Failed):';
            div.appendChild(strong);
            div.appendChild(document.createElement('br'));
            const errSpan = document.createElement('span');
            errSpan.textContent = err.message || 'Thermal printer communication error.';
            div.appendChild(errSpan);
            resultBox.appendChild(div);
        } finally {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-print"></i> <span data-i18n="testPrintBtn">${I18nManager.t('testPrintBtn')}</span>`;
        }
    }

    static handleSaveSettings() {
        const url = document.getElementById('cfgBackofficeUrl')?.value.trim();
        const uid = document.getElementById('cfgDeviceUid')?.value.trim();
        const key = document.getElementById('cfgDeviceKey')?.value.trim();
        const rate = this.getExchangeRate();

        if (!url) {
            this.showAlert('settingsAlert', 'Please enter the Back Office Address (URL)', 'danger');
            return;
        }
        if (!uid) {
            this.showAlert('settingsAlert', 'Please enter the Device ID / UID (e.g. POS-TERMINAL-01)', 'danger');
            return;
        }
        if (!key) {
            this.showAlert('settingsAlert', 'Please enter the Device API Key', 'danger');
            return;
        }

        if (!key.startsWith('pos_sec_')) {
            this.showAlert('settingsAlert', 'This is not a device key. The real key is shown only once when the device is created or its key is regenerated.', 'danger');
            return;
        }

        const keyInput = document.getElementById('cfgDeviceKey');
        if (keyInput) keyInput.value = key;

        // Collect Printer Settings
        const printerDirectEnabled = document.getElementById('cfgPrinterDirect')?.checked || false;
        const printerType = document.getElementById('cfgPrinterType')?.value || 'network';
        const printerIp = document.getElementById('cfgPrinterIp')?.value.trim() || '192.168.1.200';
        const printerPort = parseInt(document.getElementById('cfgPrinterPort')?.value) || 9100;
        const printerAutoCut = document.getElementById('cfgPrinterAutoCut')?.checked ?? true;
        const printerOpenDrawer = document.getElementById('cfgPrinterOpenDrawer')?.checked ?? true;
        const printerWasherCopy = document.getElementById('cfgPrinterWasherCopy')?.checked || false;
        const printerFallbackWindow = document.getElementById('cfgPrinterFallback')?.checked ?? true;

        // Collect Idle Timeout Setting (Requirement 3)
        const idleTimeoutMinutes = parseInt(document.getElementById('cfgIdleTimeout')?.value ?? 5);

        PosConfig.save({
            backofficeUrl: url,
            deviceUid: uid,
            deviceKey: key,
            exchangeRate: rate,
            idleTimeoutMinutes: isNaN(idleTimeoutMinutes) ? 5 : idleTimeoutMinutes,
            printerDirectEnabled,
            printerType,
            printerIp,
            printerPort,
            printerAutoCut,
            printerOpenDrawer,
            printerWasherCopy,
            printerFallbackWindow
        });
        this.lastActivityTime = Date.now();

        // Save Show Pictures preference
        const showPictures = document.getElementById('cfgShowPictures')?.checked ?? true;
        const staffId = this.currentUser?.id || this.currentUser?.username;
        PosStorage.setShowPictures(showPictures, staffId);
        this.updatePicturesToggleUI();

        // Save Dark Theme preference
        const isDark = document.getElementById('cfgDarkTheme')?.checked || false;
        PosStorage.setTheme(isDark ? 'dark' : 'light');
        this.applyTheme();

        this.renderCatalog();

        this.showAlert(
            'settingsAlert',
            {
                type: 'success',
                title: 'Settings Saved!',
                message: 'The connection and printer settings are saved on this device.'
            }
        );

        setTimeout(async () => {
            document.getElementById('modalSettings')?.classList.remove('open');
            const res = await PosApi.testConnection();
            if (res.success) {
                PosStorage.setItem('carwash_pos_has_connected', 'true');
                this.isDeviceAuthorized = true;
                this.hideDeviceLockedModal();
                this.setOnlineStatus(true);
                PosApi.syncCatalog().then(() => this.renderCatalog());
            } else {
                const errCode = res.code || res.data?.error;
                if (res.status === 403 || res.status === 401 || ['DEVICE_BLOCKED', 'UNAPPROVED_DEVICE', 'DEVICE_KEY_REQUIRED'].includes(errCode)) {
                    this.handleDeviceUnauthorized(errCode || 'DEVICE_BLOCKED', res.error);
                } else {
                    this.setOnlineStatus(false);
                }
            }
        }, 800);
    }

    // ========================================================
    // DIRECT THERMAL PRINTING DISPATCHER & ALERTS
    // ========================================================
    /**
     * Send client acknowledgement that electronic receipt was successfully received and validated
     */
    static async sendReceiptAcknowledgement(orderId, orderNumber = '') {
        if (!orderId && !orderNumber) return;
        try {
            const res = await PosApi.ackReceiptIssued(orderId, orderNumber);
            if (res && res.success) {
                PosStorage.removePendingReceiptAck(orderNumber, orderId);
                const nowIso = res.receipt_issued_at || new Date().toISOString();
                if (this.currentReceiptOrder && (this.currentReceiptOrder.id === orderId || this.currentReceiptOrder.order_number === orderNumber)) {
                    this.currentReceiptOrder.receipt_issued_at = nowIso;
                }
                if (this.lastCompletedOrder && (this.lastCompletedOrder.id === orderId || this.lastCompletedOrder.order_number === orderNumber)) {
                    this.lastCompletedOrder.receipt_issued_at = nowIso;
                }
                const synced = PosStorage.getSyncedOrders() || [];
                const found = synced.find(o => (orderId && o.id === orderId) || (orderNumber && o.order_number === orderNumber));
                if (found) {
                    found.receipt_issued_at = nowIso;
                    PosStorage.setSyncedOrders(synced);
                }
                return res;
            } else {
                PosStorage.addPendingReceiptAck(orderId, orderNumber);
            }
        } catch (err) {
            console.warn(`Receipt acknowledgement network error for #${orderNumber}, queued for retry:`, err);
            PosStorage.addPendingReceiptAck(orderId, orderNumber);
        }
    }

    static async markReceiptPrinted(order) {
        if (!order) return;
        const orderId = order.id || 0;
        const orderNumber = order.order_number || '';
        if (!orderId && !orderNumber) return;

        try {
            const res = await PosApi.markReceiptPrinted(orderId, orderNumber);
            if (res && res.success) {
                const nowIso = res.receipt_printed_at || new Date().toISOString();
                order.receipt_printed_at = nowIso;
                if (this.currentReceiptOrder && (this.currentReceiptOrder.id === orderId || this.currentReceiptOrder.order_number === orderNumber)) {
                    this.currentReceiptOrder.receipt_printed_at = nowIso;
                }
                if (this.lastCompletedOrder && (this.lastCompletedOrder.id === orderId || this.lastCompletedOrder.order_number === orderNumber)) {
                    this.lastCompletedOrder.receipt_printed_at = nowIso;
                }
                // Update local storage cached copies
                const synced = PosStorage.getSyncedOrders() || [];
                const found = synced.find(o => (orderId && o.id === orderId) || (orderNumber && o.order_number === orderNumber));
                if (found) {
                    found.receipt_printed_at = nowIso;
                    PosStorage.setSyncedOrders(synced);
                }
                if (this.currentTodayOrdersList) {
                    const foundToday = this.currentTodayOrdersList.find(o => (orderId && o.id === orderId) || (orderNumber && o.order_number === orderNumber));
                    if (foundToday) foundToday.receipt_printed_at = nowIso;
                }
                // Re-render views if visible
                const queueGrid = document.getElementById('queueGrid');
                if (queueGrid) this.renderJobQueue();
                const ordersTable = document.getElementById('todayOrdersTableBody');
                if (ordersTable) this.renderTodayOrders();
            }
        } catch (e) {
            console.warn('Failed to notify server of receipt print:', e);
        }
    }

    static async handlePrintReceiptButton() {
        if (this.isFullscreen()) {
            this.wasFullscreenPreferred = true;
        }
        const isDailyReport = this.isPrintingDailyReport;
        const order = this.currentReceiptOrder || this.lastCompletedOrder;
        if (!order && !isDailyReport) {
            alert(I18nManager.t('noOrderToPrint') || 'No order selected to print');
            return;
        }

        const cfg = PosConfig.get();
        if (!isDailyReport && cfg.printerDirectEnabled) {
            const btn = document.getElementById('btnPrintReceiptDirect');
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${I18nManager.t('printing') || 'Printing...'}`;
            }
            try {
                const isTicket = this.isPrintingWorkshopTicket;
                const res = isTicket ? await PosThermalPrinter.printWorkshopTicket(order) : await PosThermalPrinter.printReceipt(order);
                if (!res.success) {
                    this.showPrinterAlert(res.error, order);
                    if (cfg.printerFallbackWindow) {
                        this.executeBrowserPrint(order);
                    }
                } else {
                    this.hidePrinterAlert();
                    if (!isTicket && !isDailyReport) {
                        this.markReceiptPrinted(order);
                    }
                }
            } catch (e) {
                this.showPrinterAlert(e.message, order);
                if (cfg.printerFallbackWindow) {
                    this.executeBrowserPrint(order);
                }
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = `<i class="fa-solid fa-print"></i> <span data-i18n="printReceipt">${I18nManager.t('printReceipt') || 'Print 80mm'}</span>`;
                }
            }
        } else {
            this.executeBrowserPrint(order);
        }
    }

    static executeBrowserPrint(order = null) {
        const targetOrder = order || this.currentReceiptOrder || this.lastCompletedOrder;
        if (targetOrder && !this.isPrintingDailyReport && !this.isPrintingWorkshopTicket) {
            this.markReceiptPrinted(targetOrder);
        }

        if (this.isFullscreen()) {
            this.wasFullscreenPreferred = true;
        }

        const restoreFullscreen = () => {
            if (this.wasFullscreenPreferred && !this.isFullscreen()) {
                this.enterFullscreen().catch(() => { });
            }
        };

        const cleanupAndRestore = () => {
            ['pointerdown', 'click', 'keydown', 'touchstart'].forEach(evt => {
                window.removeEventListener(evt, cleanupAndRestore, true);
            });
            restoreFullscreen();
        };

        // Edge/Chrome dispatch afterprint when system print preview closes
        window.addEventListener('afterprint', () => {
            setTimeout(restoreFullscreen, 100);
            ['pointerdown', 'click', 'keydown', 'touchstart'].forEach(evt => {
                window.addEventListener(evt, cleanupAndRestore, { capture: true, once: true });
            });
        }, { once: true });

        window.print();
    }

    static async executeSilentPrint(order, isWasherTicketOnly = false, isReprint = false) {
        if (!order) return;
        if (this.isFullscreen()) {
            this.wasFullscreenPreferred = true;
        }
        const cfg = PosConfig.get();

        try {
            let res;
            if (isWasherTicketOnly) {
                res = await PosThermalPrinter.printWasherTicket(order);
            } else {
                res = await PosThermalPrinter.printReceipt(order, isReprint);
                // Print second copy for washer/workshop if enabled (Requirement 7)
                if (res.success && cfg.printerWasherCopy) {
                    await new Promise(r => setTimeout(r, 600)); // small delay for paper cut
                    await PosThermalPrinter.printWasherTicket(order);
                }
            }

            if (!res.success) {
                this.showPrinterAlert(res.error, order);
                if (cfg.printerFallbackWindow) {
                    this.executeBrowserPrint(order);
                }
            } else {
                this.hidePrinterAlert();
                if (!isWasherTicketOnly) {
                    this.markReceiptPrinted(order);
                }
            }
        } catch (e) {
            console.error('Direct print error:', e);
            this.showPrinterAlert(e.message || 'Thermal printer offline', order);
            if (cfg.printerFallbackWindow) {
                this.executeBrowserPrint(order);
            }
        }
    }

    static async printWasherTicket(orderNumberOrObj) {
        let order = orderNumberOrObj;
        if (typeof orderNumberOrObj === 'string') {
            const orders = PosStorage.getSyncedOrders();
            order = orders.find(o => o.order_number === orderNumberOrObj);
            if (!order && this.currentTodayOrdersList) {
                order = this.currentTodayOrdersList.find(o => o.order_number === orderNumberOrObj);
            }
            if (!order && this.lastCreatedOrderRecord && this.lastCreatedOrderRecord.order_number === orderNumberOrObj) {
                order = this.lastCreatedOrderRecord;
            }
            if (!order && this.lastCompletedOrder && this.lastCompletedOrder.order_number === orderNumberOrObj) {
                order = this.lastCompletedOrder;
            }
        }

        if (!order) {
            alert(I18nManager.t('noOrderToPrint') || 'Cannot find order details for washer ticket.');
            return;
        }

        const cfg = PosConfig.get();
        if (cfg.printerDirectEnabled) {
            try {
                const res = await PosThermalPrinter.printWasherTicket(order);
                if (!res.success) {
                    this.showPrinterAlert(res.error, order);
                    if (cfg.printerFallbackWindow) {
                        this.renderWorkshopTicket(order);
                        document.getElementById('modalReceipt')?.classList.add('open');
                        this.executeBrowserPrint();
                    }
                } else {
                    this.hidePrinterAlert();
                }
            } catch (e) {
                this.showPrinterAlert(e.message, order);
                if (cfg.printerFallbackWindow) {
                    this.renderWorkshopTicket(order);
                    document.getElementById('modalReceipt')?.classList.add('open');
                    this.executeBrowserPrint();
                }
            }
        } else {
            this.renderWorkshopTicket(order);
            document.getElementById('modalReceipt')?.classList.add('open');
        }
    }

    static showPrinterAlert(errorMsg, order) {
        this.lastFailedPrintOrder = order;

        // 1. Floating Banner Alert
        const banner = document.getElementById('posPrinterAlertBanner');
        const bannerMsg = document.getElementById('posPrinterAlertMsg');
        if (banner && bannerMsg) {
            const ordNum = order?.order_number ? ` (#${this.escapeHtml(order.order_number)})` : '';
            bannerMsg.innerHTML = `ម៉ាស៊ីនព្រីនមិនដំណើរការ ឬដាច់ខ្សែ៖ <strong>${this.escapeHtml(errorMsg || 'Cannot connect')}</strong><br>ការកុម្ម៉ង់${ordNum}ត្រូវបានរក្សាទុកយ៉ាងមានសុវត្ថិភាព! អ្នកអាចចុច <strong>ព្រីនម្តងទៀត</strong> នៅពេលម៉ាស៊ីនព្រីនបើកឡើងវិញ។`;
            banner.style.display = 'block';
        }

        // 2. Receipt Modal Alert (if open)
        const modalAlert = document.getElementById('rcptPrinterAlert');
        const modalMsg = document.getElementById('rcptPrinterAlertMsg');
        if (modalAlert && modalMsg) {
            modalMsg.textContent = `ម៉ាស៊ីនព្រីនដាច់ការតភ្ជាប់ (${errorMsg})។ ការកុម្ម៉ង់ត្រូវបានរក្សាទុកជោគជ័យ!`;
            modalAlert.style.display = 'flex';
        }
    }

    static hidePrinterAlert() {
        const banner = document.getElementById('posPrinterAlertBanner');
        if (banner) banner.style.display = 'none';
        const modalAlert = document.getElementById('rcptPrinterAlert');
        if (modalAlert) modalAlert.style.display = 'none';
    }

    static showAlert(elementId, message, type = 'info') {
        const el = document.getElementById(elementId);
        if (!el) return;

        let alertType = type;
        let titleText = '';
        let bodyText = '';
        let iconClass = '';

        if (message && typeof message === 'object') {
            alertType = message.type || type || 'info';
            titleText = message.title || '';
            bodyText = message.message || '';
            iconClass = message.icon || '';
        } else if (typeof message === 'string') {
            const match = message.match(/^<strong>(.*?)<\/strong>\s*(.*)$/i);
            if (match) {
                titleText = match[1].replace(/<[^>]+>/g, '').trim();
                bodyText = match[2].replace(/<[^>]+>/g, '').trim();
            } else {
                bodyText = message.replace(/<[^>]+>/g, '').trim();
            }
        }

        if (!iconClass) {
            switch (alertType) {
                case 'success':
                    iconClass = 'fa-solid fa-circle-check';
                    break;
                case 'danger':
                    iconClass = 'fa-solid fa-circle-xmark';
                    break;
                case 'warning':
                    iconClass = 'fa-solid fa-triangle-exclamation';
                    break;
                default:
                    iconClass = 'fa-solid fa-circle-info';
                    break;
            }
        }

        el.className = `alert alert-${alertType}`;
        el.style.display = 'flex';
        el.style.alignItems = 'flex-start';
        el.style.gap = '8px';

        // Clear existing children safely using DOM methods
        el.textContent = '';

        const iconEl = document.createElement('i');
        iconEl.className = iconClass;
        iconEl.style.fontSize = '1.2rem';
        iconEl.style.marginTop = '2px';
        iconEl.style.flexShrink = '0';
        el.appendChild(iconEl);

        const contentEl = document.createElement('div');
        contentEl.style.flex = '1';

        if (titleText) {
            const strongEl = document.createElement('strong');
            strongEl.textContent = titleText;
            contentEl.appendChild(strongEl);
            if (bodyText) {
                contentEl.appendChild(document.createElement('br'));
            }
        }

        if (bodyText) {
            const textSpan = document.createElement('span');
            textSpan.textContent = bodyText;
            contentEl.appendChild(textSpan);
        }

        el.appendChild(contentEl);
    }

    static clearAlert(elementId) {
        const el = document.getElementById(elementId);
        if (el) el.style.display = 'none';
    }

    // ========================================================
    // REQUIREMENT 3: APP STYLED IN-APP ALERT & CONFIRM DIALOGS
    // ========================================================
    static showAppAlert(message, type = 'info', title = null) {
        return new Promise((resolve) => {
            const modal = document.getElementById('modalAppAlert');
            const msgEl = document.getElementById('appAlertMessage');
            const titleEl = document.getElementById('appAlertTitle');
            const iconEl = document.getElementById('appAlertIcon');
            const okBtn = document.getElementById('btnAppAlertOk');

            if (!modal) {
                console.log(message);
                resolve();
                return;
            }

            const isKm = (I18nManager.getLang() === 'km');
            const defaultTitle = isKm ? 'ដំណឹង' : 'Notice';
            if (titleEl) titleEl.textContent = title || defaultTitle;
            if (msgEl) msgEl.textContent = message || '';

            if (iconEl) {
                if (type === 'danger' || type === 'error') {
                    iconEl.innerHTML = '<i class="fa-solid fa-circle-exclamation"></i>';
                    iconEl.style.color = '#dc2626';
                } else if (type === 'warning') {
                    iconEl.innerHTML = '<i class="fa-solid fa-triangle-exclamation"></i>';
                    iconEl.style.color = '#f59e0b';
                } else if (type === 'success') {
                    iconEl.innerHTML = '<i class="fa-solid fa-circle-check"></i>';
                    iconEl.style.color = '#16a34a';
                } else {
                    iconEl.innerHTML = '<i class="fa-solid fa-circle-info"></i>';
                    iconEl.style.color = 'var(--primary)';
                }
            }

            const cleanup = () => {
                modal.classList.remove('open');
                okBtn?.removeEventListener('click', handleOk);
                document.removeEventListener('keydown', handleKey);
                resolve();
            };

            const handleOk = (e) => {
                e?.preventDefault();
                cleanup();
            };

            const handleKey = (e) => {
                if (e.key === 'Escape' || e.key === 'Enter') {
                    e.preventDefault();
                    cleanup();
                }
            };

            okBtn?.addEventListener('click', handleOk, { once: true });
            document.addEventListener('keydown', handleKey);

            I18nManager.applyToDOM();
            modal.classList.add('open');
            setTimeout(() => okBtn?.focus(), 60);
        });
    }

    static showAppConfirm(message, title = null, buttonLabels = null) {
        return new Promise((resolve) => {
            const modal = document.getElementById('modalAppConfirm');
            const msgEl = document.getElementById('appConfirmMessage');
            const titleEl = document.getElementById('appConfirmTitle');
            const okBtn = document.getElementById('btnAppConfirmOk');
            const cancelBtn = document.getElementById('btnAppConfirmCancel');

            if (!modal) {
                resolve(window.confirm(message));
                return;
            }

            const isKm = (I18nManager.getLang() === 'km');
            const defaultTitle = isKm ? 'ការបញ្ជាក់' : 'Confirmation';
            const originalOkLabel = okBtn?.textContent;
            const originalCancelLabel = cancelBtn?.textContent;
            if (titleEl) titleEl.textContent = title || defaultTitle;
            if (msgEl) msgEl.textContent = message || '';

            const cleanup = (result) => {
                modal.classList.remove('open');
                okBtn?.removeEventListener('click', handleOk);
                cancelBtn?.removeEventListener('click', handleCancel);
                document.removeEventListener('keydown', handleKey);
                if (okBtn && originalOkLabel !== undefined) okBtn.textContent = originalOkLabel;
                if (cancelBtn && originalCancelLabel !== undefined) cancelBtn.textContent = originalCancelLabel;
                resolve(result);
            };

            const handleOk = (e) => {
                e?.preventDefault();
                cleanup(true);
            };

            const handleCancel = (e) => {
                e?.preventDefault();
                cleanup(false);
            };

            const handleKey = (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    cleanup(false);
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    cleanup(true);
                }
            };

            okBtn?.addEventListener('click', handleOk, { once: true });
            cancelBtn?.addEventListener('click', handleCancel, { once: true });
            document.addEventListener('keydown', handleKey);

            I18nManager.applyToDOM();
            if (okBtn && buttonLabels?.confirmLabel) okBtn.textContent = buttonLabels.confirmLabel;
            if (cancelBtn && buttonLabels?.cancelLabel) cancelBtn.textContent = buttonLabels.cancelLabel;
            modal.classList.add('open');
            setTimeout(() => okBtn?.focus(), 60);
        });
    }

    // ========================================================
    // REQUIREMENT 2: VEHICLE PLATE & TYPE PROMPT WINDOW
    // ========================================================
    static promptVehiclePlate(defaultVtype = 'small_car') {
        return new Promise((resolve) => {
            const modal = document.getElementById('modalPromptPlate');
            const input = document.getElementById('promptPlateInput');
            const errorEl = document.getElementById('promptPlateError');
            const btnSave = document.getElementById('btnSavePromptPlate');
            const btnCancel = document.getElementById('btnCancelPromptPlate');
            const btnClose = document.getElementById('btnClosePromptPlate');
            const vtypeBtns = modal?.querySelectorAll('.prompt-vtype-btn') || [];

            if (!modal || !input) {
                const entered = window.prompt(I18nManager.t('plateRequiredPrompt') || 'Please enter vehicle plate:');
                if (entered && entered.trim()) {
                    resolve({ plate: entered.trim().toUpperCase(), vehicleType: defaultVtype });
                } else {
                    resolve(null);
                }
                return;
            }

            // Set default selected vehicle type
            let currentVtype = defaultVtype || 'small_car';
            vtypeBtns.forEach(btn => {
                btn.classList.toggle('active', btn.getAttribute('data-vtype') === currentVtype);
            });

            const onVtypeClick = (e) => {
                const btn = e.target.closest('.prompt-vtype-btn');
                if (!btn) return;
                currentVtype = btn.getAttribute('data-vtype') || 'small_car';
                vtypeBtns.forEach(b => b.classList.toggle('active', b === btn));
            };
            vtypeBtns.forEach(b => b.addEventListener('click', onVtypeClick));

            input.value = '';
            if (errorEl) errorEl.style.display = 'none';

            const cleanup = (result) => {
                modal.classList.remove('open');
                btnSave?.removeEventListener('click', handleSave);
                btnCancel?.removeEventListener('click', handleCancel);
                btnClose?.removeEventListener('click', handleCancel);
                input?.removeEventListener('keydown', handleInputKey);
                document.removeEventListener('keydown', handleModalKey);
                vtypeBtns.forEach(b => b.removeEventListener('click', onVtypeClick));
                resolve(result);
            };

            const handleSave = (e) => {
                e?.preventDefault();
                const plateVal = (input.value || '').trim().toUpperCase();
                if (!plateVal || plateVal === 'WALK-IN') {
                    if (errorEl) errorEl.style.display = 'block';
                    input.focus();
                    return;
                }
                cleanup({ plate: plateVal, vehicleType: currentVtype });
            };

            const handleCancel = (e) => {
                e?.preventDefault();
                cleanup(null);
            };

            const handleInputKey = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSave(e);
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    handleCancel(e);
                }
            };

            const handleModalKey = (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    handleCancel(e);
                }
            };

            btnSave?.addEventListener('click', handleSave);
            btnCancel?.addEventListener('click', handleCancel);
            btnClose?.addEventListener('click', handleCancel);
            input?.addEventListener('keydown', handleInputKey);
            document.addEventListener('keydown', handleModalKey);

            I18nManager.applyToDOM();
            modal.classList.add('open');
            setTimeout(() => {
                input.focus();
                input.select();
            }, 60);
        });
    }

    // ========================================================
    // CASHIER CONTROL & SECURITY METHODS (Requirements 1-8)
    // ========================================================

    static activeShift = null;
    static isDayLocked = false;
    static currentBankSlipBase64 = null;
    static pendingStockOverrideProd = null;
    static mgrPinInput = '';
    static managerPinCallback = null;

    // 1. Shift Controls & Badge Management
    static shiftBadgeState = 'no_shift';
    static oldShiftNeedingReview = null;
    static endShiftMode = 'solo';

    static updateShiftStatusBadge(state, data = null) {
        this.shiftBadgeState = state;
        const badge = document.getElementById('posShiftStatusBadge');
        const icon = document.getElementById('posShiftStatusIcon');
        const text = document.getElementById('posShiftStatusText');
        if (!badge || !icon || !text) return;

        badge.style.display = 'inline-flex';

        if (state === 'day_closed') {
            badge.style.border = '1px solid #cbd5e1';
            badge.style.background = '#f1f5f9';
            badge.style.color = '#475569';
            icon.className = 'fa-solid fa-lock';
            text.textContent = 'Today Closed (Opens Tomorrow)';
        } else if (state === 'needs_review') {
            this.oldShiftNeedingReview = data;
            badge.style.border = '1px solid #fdba74';
            badge.style.background = '#fff7ed';
            badge.style.color = '#c2410c';
            icon.className = 'fa-solid fa-triangle-exclamation';
            text.textContent = 'Shift Needs Manager Review';
        } else if (state === 'active') {
            const floatUsd = parseFloat(data?.opening_cash_usd || 0).toFixed(2);
            badge.style.border = '1px solid #a7f3d0';
            badge.style.background = '#ecfdf5';
            badge.style.color = '#059669';
            icon.className = 'fa-solid fa-cash-register';
            text.textContent = `Shift Active (Float: $${floatUsd})`;
        } else {
            // no_shift
            badge.style.border = '1px solid #fecaca';
            badge.style.background = '#fef2f2';
            badge.style.color = '#dc2626';
            icon.className = 'fa-solid fa-cash-register';
            text.textContent = 'No Active Shift - Click to Open';
        }
    }

    static async checkCashierShift() {
        if (!this.currentUser || this.currentUser.role !== 'cashier') {
            const badge = document.getElementById('posShiftStatusBadge');
            if (badge) badge.style.display = 'none';
            return;
        }
        try {
            // First check if today's business day is already closed
            const lockCheck = await PosApi.request('get_day_lock_status', {});
            if (lockCheck && lockCheck.is_locked && lockCheck.lock_reason === 'day_closed') {
                this.activeShift = null;
                PosStorage.removeCurrentShift();
                this.updateShiftRegisterBlocked(true);
                this.updateShiftStatusBadge('day_closed');
                this.showAppAlert('Today is closed. Sales will open again tomorrow.', 'warning', 'Day Closed');
                setTimeout(() => {
                    this.handleLogout();
                }, 1000);
                return;
            }

            const res = await PosApi.getShiftStatus(this.currentUser.id);
            if (res && res.needs_manager_review && res.old_shift) {
                this.activeShift = null;
                this.oldShiftNeedingReview = res.old_shift;
                PosStorage.removeCurrentShift();
                this.updateShiftRegisterBlocked(true);
                this.updateShiftStatusBadge('needs_review', res.old_shift);
                this.showOldShiftAlert(res.old_shift);
                return;
            }

            if (res && res.has_active_shift && res.shift) {
                this.activeShift = res.shift;
                PosStorage.setCurrentShift(res.shift);
                this.updateShiftRegisterBlocked(false);
                this.updateShiftStatusBadge('active', res.shift);
            } else {
                this.activeShift = null;
                PosStorage.removeCurrentShift();
                this.updateShiftRegisterBlocked(true);
                this.updateShiftStatusBadge('no_shift');
                this.showStartShiftModal();
            }
        } catch (err) {
            console.warn('Could not verify shift status from backend:', err);
        }
    }

    static showOldShiftAlert(oldShift) {
        const modal = document.getElementById('modalOldShiftAlert');
        if (!modal) return;
        const details = document.getElementById('oldShiftDetailsBox');
        if (details) {
            const started = this.escapeHtml(oldShift?.started_at || 'Previous Day');
            const floatUsd = parseFloat(oldShift?.opening_cash_usd || 0).toFixed(2);
            details.innerHTML = `
                <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
                    <span style="color: var(--text-muted);">Shift ID:</span>
                    <strong style="font-family: monospace;">${this.escapeHtml(oldShift?.shift_uid || ('#' + (oldShift?.id || '')))}</strong>
                </div>
                <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
                    <span style="color: var(--text-muted);">Cashier:</span>
                    <strong>${this.escapeHtml(oldShift?.cashier_name || 'Cashier')}</strong>
                </div>
                <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
                    <span style="color: var(--text-muted);">Started At:</span>
                    <span>${started}</span>
                </div>
                <div style="display: flex; justify-content: space-between;">
                    <span style="color: var(--text-muted);">Opening Float:</span>
                    <strong style="color: var(--primary);">$${floatUsd}</strong>
                </div>
            `;
        }
        const mgrForm = document.getElementById('oldShiftManagerForm');
        if (mgrForm) mgrForm.style.display = 'none';
        const btnShow = document.getElementById('btnShowManagerReviewForm');
        if (btnShow) btnShow.style.display = 'inline-flex';
        const btnSubmit = document.getElementById('btnSubmitManagerReview');
        if (btnSubmit) btnSubmit.style.display = 'none';

        modal.classList.add('open');
    }

    static async handleSubmitManagerReview() {
        if (!this.oldShiftNeedingReview) return;
        const countUsd = parseFloat(document.getElementById('reviewCountUsd')?.value || 0);
        const countKhr = parseInt(document.getElementById('reviewCountKhr')?.value || 0);
        const mgrUser = document.getElementById('reviewMgrUsername')?.value.trim() || '';
        const mgrPin = document.getElementById('reviewMgrPin')?.value.trim() || '';
        const reason = document.getElementById('reviewReason')?.value.trim() || '';
        const btn = document.getElementById('btnSubmitManagerReview');

        if (!mgrUser) {
            alert('Please enter Manager Username');
            return;
        }
        if (!mgrPin || mgrPin.length < 4) {
            alert('Please enter Manager PIN');
            return;
        }
        if (!reason || reason.length < 3) {
            alert('Please enter a written review reason (minimum 3 characters)');
            return;
        }

        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Closing shift...`;

        try {
            const res = await PosApi.managerReviewShift({
                shiftId: this.oldShiftNeedingReview.id,
                countedCashUsd: countUsd,
                countedCashKhr: countKhr,
                managerUsername: mgrUser,
                managerPin: mgrPin,
                reason
            });
            if (res && res.success) {
                document.getElementById('modalOldShiftAlert')?.classList.remove('open');
                this.oldShiftNeedingReview = null;
                this.showToastNotice('Overnight shift reviewed and closed. You can now open today\'s shift.', 'success');
                await this.checkCashierShift();
            } else {
                alert(res?.error || 'Failed to review and close shift');
            }
        } catch (err) {
            alert(err.message || 'Failed to review and close shift');
        } finally {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-circle-check mr-1"></i> Close Overnight Shift`;
        }
    }

    static showStartShiftModal() {
        const modal = document.getElementById('modalStartShift');
        if (!modal) return;
        const nameEl = document.getElementById('startShiftCashierName');
        if (nameEl) nameEl.textContent = `${this.currentUser?.full_name || 'Cashier'} (@${this.currentUser?.username || ''})`;
        const usdInp = document.getElementById('startShiftUsd');
        const khrInp = document.getElementById('startShiftKhr');
        const notesInp = document.getElementById('startShiftNotes');
        if (usdInp) usdInp.value = '';
        if (khrInp) khrInp.value = '';
        if (notesInp) notesInp.value = '';
        modal.classList.add('open');
        this.updateShiftRegisterBlocked(true);
    }

    static updateShiftRegisterBlocked(isBlocked) {
        const payBtn = document.getElementById('btnOpenCheckout') || document.getElementById('btnOpenPaymentModal');
        if (!payBtn) return;
        if (isBlocked) {
            payBtn.disabled = true;
            payBtn.classList.remove('is-active');
            payBtn.classList.add('is-disabled');
            payBtn.style.opacity = '0.5';
            payBtn.style.pointerEvents = 'none';
            payBtn.innerHTML = `
                <span class="btn-checkout-content">
                    <i class="fa-solid fa-door-closed checkout-btn-icon"></i>
                    <span class="checkout-btn-text">Start Shift First</span>
                </span>
            `;
            const helperText = document.getElementById('checkoutHelperText');
            if (helperText) {
                helperText.style.display = 'flex';
                helperText.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> <span>Open cash drawer shift to start sales</span>`;
            }
        } else if (!this.isDayLocked && !this.isDayClosed) {
            payBtn.style.opacity = '1';
            payBtn.style.pointerEvents = '';
            this.updateCheckoutButtonState();
        }
    }

    static async handleStartShiftSubmit() {
        if (!this.isDeviceAuthorized) {
            const btn = document.getElementById('btnConfirmStartShift');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-door-open mr-1"></i> <span data-i18n="openShiftBtn">បើកវេនការងារ (Open Shift)</span>`;
            }
            document.getElementById('modalStartShift')?.classList.remove('open');
            this.handleDeviceUnauthorized(this.lastDeviceErrorCode || 'DEVICE_BLOCKED', 'This terminal is not authorized. The device key was revoked or deleted in the Back Office.');
            return;
        }

        const usdInp = document.getElementById('startShiftUsd');
        const khrInp = document.getElementById('startShiftKhr');
        const notesInp = document.getElementById('startShiftNotes');
        const btn = document.getElementById('btnConfirmStartShift');

        const openingUsd = parseFloat(usdInp?.value || 0);
        const openingKhr = parseInt(khrInp?.value || 0);
        const notes = notesInp?.value.trim() || '';

        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Opening Shift...`;

        try {
            const res = await PosApi.startShift({
                cashierId: this.currentUser?.id,
                cashierName: this.currentUser?.full_name,
                openingCashUsd: openingUsd,
                openingCashKhr: openingKhr,
                notes
            });
            if (res && res.success) {
                this.activeShift = res.shift || {
                    id: res.shift_id,
                    shift_uid: res.shift_uid,
                    cashier_id: this.currentUser?.id,
                    cashier_name: this.currentUser?.full_name,
                    opening_cash_usd: openingUsd,
                    opening_cash_khr: openingKhr,
                    started_at: new Date().toISOString()
                };
                PosStorage.setCurrentShift(this.activeShift);
                document.getElementById('modalStartShift')?.classList.remove('open');
                this.updateShiftRegisterBlocked(false);
                this.updateShiftStatusBadge('active', this.activeShift);
                this.showToastNotice('Shift started successfully! Starting cash recorded.', 'success');

                // Print Open Float Slip directly on 80mm thermal printer
                if (res.slip && window.PosThermalPrinter && PosThermalPrinter.printOpenShiftSlip) {
                    PosThermalPrinter.printOpenShiftSlip(res.slip);
                }
            } else {
                alert(res?.error || 'Failed to start shift');
            }
        } catch (err) {
            alert(err.message || 'Failed to start shift');
        } finally {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-door-open mr-1"></i> <span data-i18n="openShiftBtn">បើកវេនការងារ (Open Shift)</span>`;
        }
    }

    static setEndShiftMode(mode) {
        this.endShiftMode = mode;
        const incWrap = document.getElementById('endShiftIncomingWrap');
        const signoffTitle = document.getElementById('endShiftSignoffTitle');
        const outPinLabel = document.getElementById('endShiftOutPinLabel');
        const submitText = document.getElementById('btnConfirmEndShiftText');
        const modalTitle = document.getElementById('endShiftModalTitle');
        const headerIcon = document.getElementById('endShiftHeaderIcon');
        const isKm = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km');

        if (mode === 'solo') {
            if (modalTitle) modalTitle.textContent = isKm ? 'បញ្ចប់វេនធ្វើការ (End Shift)' : 'End Shift (Solo)';
            if (headerIcon) headerIcon.className = 'fa-solid fa-door-open';
            if (incWrap) incWrap.style.display = 'none';
            if (signoffTitle) signoffTitle.innerHTML = `<i class="fa-solid fa-key mr-1"></i> ${isKm ? 'ការបញ្ជាក់ដោយកូដសម្ងាត់បេឡាករ (PIN)' : 'Cashier Sign-off (Solo PIN)'}`;
            if (outPinLabel) outPinLabel.textContent = isKm ? 'លេខកូដសម្ងាត់ PIN បេឡាករ *' : 'Cashier Security PIN *';
            if (submitText) submitText.textContent = isKm ? 'បញ្ចប់វេនធ្វើការ (End Shift)' : 'End Shift (Solo)';
        } else {
            if (modalTitle) modalTitle.textContent = isKm ? 'ប្ដូរវេន / ផ្ទេរវេន (Shift Handover)' : 'Switch User / Shift Handover';
            if (headerIcon) headerIcon.className = 'fa-solid fa-handshake';
            if (incWrap) incWrap.style.display = 'block';
            if (signoffTitle) signoffTitle.innerHTML = `<i class="fa-solid fa-key mr-1"></i> ${isKm ? 'ការបញ្ជាក់ផ្ទេរវេន (PIN ទាំងពីរ)' : 'Handover Sign-off (Both PINs)'}`;
            if (outPinLabel) outPinLabel.textContent = isKm ? 'លេខកូដសម្ងាត់ PIN បេឡាករបញ្ចប់ *' : 'Outgoing Cashier PIN *';
            if (submitText) submitText.textContent = isKm ? 'បញ្ចប់ការផ្ទេរវេន (Handover)' : 'Complete Handover';
        }
    }

    static showEndShiftModal(mode = 'solo') {
        const modal = document.getElementById('modalEndShift');
        if (!modal) return;
        const curCashier = document.getElementById('endShiftCurrentCashier');
        const startTime = document.getElementById('endShiftStartTime');
        if (curCashier) curCashier.textContent = `${this.currentUser?.full_name || 'Cashier'} (@${this.currentUser?.username || ''})`;
        if (startTime) {
            const shift = this.activeShift || PosStorage.getCurrentShift();
            startTime.textContent = shift?.opened_at || shift?.started_at || 'Current Shift';
        }
        const countUsd = document.getElementById('endShiftCountUsd');
        const countKhr = document.getElementById('endShiftCountKhr');
        const outPin = document.getElementById('endShiftOutPin');
        const inUser = document.getElementById('endShiftInUser');
        const inPin = document.getElementById('endShiftInPin');
        const notes = document.getElementById('endShiftNotes');

        if (countUsd) countUsd.value = '';
        if (countKhr) countKhr.value = '';
        if (outPin) outPin.value = '';
        if (inUser) inUser.value = '';
        if (inPin) inPin.value = '';
        if (notes) notes.value = '';

        this.setEndShiftMode(mode);
        modal.classList.add('open');
    }

    static async handleEndShiftSubmit() {
        const shift = this.activeShift || PosStorage.getCurrentShift();
        const shiftId = shift?.id || 0;
        const countUsd = parseFloat(document.getElementById('endShiftCountUsd')?.value || 0);
        const countKhr = parseInt(document.getElementById('endShiftCountKhr')?.value || 0);
        const outPin = document.getElementById('endShiftOutPin')?.value.trim() || '';
        const inUser = document.getElementById('endShiftInUser')?.value.trim() || '';
        const inPin = document.getElementById('endShiftInPin')?.value.trim() || '';
        const notes = document.getElementById('endShiftNotes')?.value.trim() || '';
        const btn = document.getElementById('btnConfirmEndShift');
        const isSolo = (this.endShiftMode === 'solo');

        if (!outPin || outPin.length < 4) {
            alert('Please enter your cashier security PIN');
            return;
        }
        if (!isSolo) {
            if (!inUser) {
                alert('Please enter the incoming next cashier username');
                return;
            }
            if (!inPin || inPin.length < 4) {
                alert('Please enter the incoming next cashier PIN');
                return;
            }
        }

        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Closing shift...`;

        try {
            const res = await PosApi.endShift({
                shiftId,
                countedCashUsd: countUsd,
                countedCashKhr: countKhr,
                outgoingPin: outPin,
                incomingUsername: isSolo ? '' : inUser,
                incomingPin: isSolo ? '' : inPin,
                isSolo,
                notes
            });
            if (res && res.success) {
                document.getElementById('modalEndShift')?.classList.remove('open');
                this.activeShift = null;
                PosStorage.removeCurrentShift();
                this.updateShiftRegisterBlocked(true);
                this.updateShiftStatusBadge('no_shift');

                // Print End Shift Slip directly on 80mm thermal printer
                if (res.slip && window.PosThermalPrinter && PosThermalPrinter.printEndShiftSlip) {
                    PosThermalPrinter.printEndShiftSlip(res.slip);
                }

                const diffMsg = (res.total_difference_usd !== undefined) ? ` Expected: $${parseFloat(res.expected_cash_usd || 0).toFixed(2)}, Counted: $${countUsd.toFixed(2)}, Diff: $${parseFloat(res.total_difference_usd || 0).toFixed(2)}.` : '';
                this.showAppAlert(`Shift ended successfully (${isSolo ? 'Solo' : 'Handover'}).${diffMsg} Printing slip...`, 'success', 'Shift Closed');
                setTimeout(() => this.handleLogout(), 2500);
            } else {
                alert(res?.error || 'Failed to end shift');
            }
        } catch (err) {
            alert(err.message || 'Failed to end shift');
        } finally {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-lock mr-1"></i> <span id="btnConfirmEndShiftText">${isSolo ? 'End Shift (Solo)' : 'Complete Handover'}</span>`;
        }
    }

    static async showEndDayModal() {
        document.getElementById('modalCashierActions')?.classList.remove('open');
        const modal = document.getElementById('modalEndDay');
        if (!modal) return;
        const curStaff = document.getElementById('endDayCurrentStaff');
        const curDate = document.getElementById('endDayCurrentDate');
        if (curStaff) curStaff.textContent = `${this.currentUser?.full_name || 'Staff'} (@${this.currentUser?.username || ''})`;
        if (curDate) {
            const d = new Date();
            curDate.textContent = d.toISOString().substring(0, 10);
        }
        const pin = document.getElementById('endDayPin');
        const notes = document.getElementById('endDayNotes');

        if (pin) pin.value = '';
        if (notes) notes.value = '';

        // UI sections
        const openNotice = document.getElementById('endDayOpenShiftsNotice');
        const openList = document.getElementById('endDayOpenShiftsList');
        const btnGoShift = document.getElementById('btnEndDayGoToEndShift');
        const btnForceEnd = document.getElementById('btnEndDayForceEnd');
        const summarySec = document.getElementById('endDayShiftSummarySection');
        const fastCloseSec = document.getElementById('endDayFastCloseSection');
        const confirmBtn = document.getElementById('btnConfirmEndDay');
        const signoffSec = document.getElementById('endDaySignoffSection');
        const notesGroup = document.getElementById('endDayNotesGroup');
        const isKm = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km');

        if (confirmBtn) {
            confirmBtn.disabled = true;
            confirmBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i> Checking shifts...`;
        }

        modal.classList.add('open');

        // Check active open shifts
        try {
            const todayStr = (new Date()).toISOString().substring(0, 10);
            const res = await PosApi.call('get_open_shifts', { date: todayStr });
            this.unfinishedOrdersCount = parseInt(res?.unfinished_orders_count ?? 0, 10);

            // Update Unfinished Orders Warning Banner (Proposal 5: both fast-close and standard close)
            const unfAlert = document.getElementById('endDayUnfinishedOrdersAlert');
            const unfText = document.getElementById('endDayUnfinishedOrdersText');
            const chkUnf = document.getElementById('chkConfirmCloseWithUnfinished');
            if (chkUnf) chkUnf.checked = false;

            if (unfAlert) {
                if (this.unfinishedOrdersCount > 0) {
                    unfAlert.style.display = 'block';
                    if (unfText) {
                        unfText.innerHTML = isKm 
                            ? `បច្ចុប្បន្នមានការបញ្ជាទិញចំនួន <strong>${this.unfinishedOrdersCount}</strong> មិនទាន់បញ្ចប់នៅឡើយ (កំពុងរង់ចាំ កំពុងលាង ឬកំពុងដំណើរការ)។ ការបិទបញ្ជីថ្ងៃនឹងមិនលុបចោលការបញ្ជាទិញទាំងនេះទេ ប៉ុន្តែលោកអ្នកត្រូវតែទទួលស្គាល់មុនពេលបិទបញ្ជី។`
                            : `There are currently <strong>${this.unfinishedOrdersCount}</strong> active unfinished order(s) (waiting, washing, or in progress). Closing the day does not cancel these orders, but you must confirm acknowledgment before proceeding.`;
                    }
                } else {
                    unfAlert.style.display = 'none';
                }
            }
            const curRole = (this.currentUser?.role || '').toLowerCase();
            const isManagerOrOwner = ['owner', 'admin', 'manager', 'system_admin'].includes(curRole);
            const curUserId = this.currentUser?.id;

            const shifts = res?.shifts || [];
            const openCount = res?.count || shifts.length;
            const isOnlyMyShiftOpen = (openCount === 1 && parseInt(shifts[0]?.cashier_id) === parseInt(curUserId));

            if (isOnlyMyShiftOpen) {
                // Shortcut Mode: Current cashier's shift is the ONLY active open shift!
                this.isFastCloseMode = true;
                this.fastCloseShiftId = shifts[0].id;

                const modalTitle = document.getElementById('endDayModalTitle');
                if (modalTitle) modalTitle.textContent = isKm ? 'បិទវេន និងបិទបញ្ជីថ្ងៃ (End Shift & Close Day)' : 'End Shift & Close Day';

                if (openNotice) openNotice.style.display = 'none';
                if (summarySec) summarySec.style.display = 'none';
                if (fastCloseSec) fastCloseSec.style.display = 'block';
                if (signoffSec) signoffSec.style.display = 'block';
                if (notesGroup) notesGroup.style.display = 'block';

                const usdInp = document.getElementById('fastCloseCountUsd');
                const khrInp = document.getElementById('fastCloseCountKhr');
                if (usdInp) usdInp.value = '';
                if (khrInp) khrInp.value = '';

                if (confirmBtn) {
                    confirmBtn.disabled = false;
                    confirmBtn.innerHTML = `<i class="fa-solid fa-lock mr-1"></i> <span id="btnConfirmEndDayText">${isKm ? 'បិទវេន & បិទបញ្ជីថ្ងៃ (End Shift & Close Day)' : 'End Shift & Close Day'}</span>`;
                }
            } else if (openCount > 0) {
                // Blocked Mode: Other cashiers' shifts are still open (or multiple open shifts)
                this.isFastCloseMode = false;
                this.cachedOpenShifts = shifts;

                const modalTitle = document.getElementById('endDayModalTitle');
                if (modalTitle) modalTitle.textContent = isKm ? 'បិទបញ្ជីប្រចាំថ្ងៃ (End Day)' : 'End Day (Daily Z-Report)';

                if (openNotice) openNotice.style.display = 'block';
                if (fastCloseSec) fastCloseSec.style.display = 'none';
                if (summarySec) summarySec.style.display = 'none';
                if (signoffSec) signoffSec.style.display = 'none';
                if (notesGroup) notesGroup.style.display = 'none';

                if (openList) {
                    const shiftListHtml = shifts.map(s => {
                        const start = s.started_at ? (new Date(s.started_at.replace(' ', 'T'))).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
                        const isMine = (parseInt(s.cashier_id) === parseInt(curUserId));
                        return `<div style="margin-bottom: 4px;">• <strong>Shift #${s.id}</strong> (Cashier: <strong>${PosUtils.escapeHtml(s.cashier_name)}</strong>${start ? ', started at ' + start : ''})${isMine ? ' <span class="badge badge-primary" style="font-size: 0.7rem;">Your Shift</span>' : ''}</div>`;
                    }).join('');
                    openList.innerHTML = `<div>${isKm ? 'វេនការងារខាងក្រោមត្រូវតែបិទមុនពេលបិទបញ្ជីថ្ងៃ (មិនអាចប្រើផ្លូវកាត់បានទេ ប្រសិនបើមានវេនអ្នកផ្សេងកំពុងបើក)៖' : 'The following active shift(s) must be ended before closing the business day (fast close shortcut refused while other shifts are open):'}</div><div style="margin-top: 6px; padding: 6px 10px; background: rgba(255,255,255,0.7); border-radius: 4px; border: 1px solid #fecdd3;">${shiftListHtml}</div>`;
                }

                // Check if current user owns any of these open shifts
                const userHasOpenShift = shifts.some(s => parseInt(s.cashier_id) === parseInt(curUserId));
                if (btnGoShift) btnGoShift.style.display = userHasOpenShift ? 'inline-flex' : 'none';
                if (btnForceEnd) btnForceEnd.style.display = isManagerOrOwner ? 'inline-flex' : 'none';

                if (confirmBtn) {
                    confirmBtn.disabled = true;
                    confirmBtn.innerHTML = `<i class="fa-solid fa-ban mr-1"></i> <span>${isKm ? 'មិនអាចបិទបញ្ជី៖ មានវេនផ្សេងបើក' : 'Cannot Close: Other Shifts Open'}</span>`;
                }
            } else {
                // Standard Close Day: No active open shifts (all shifts already completed or 0 shifts)
                this.isFastCloseMode = false;
                this.cachedOpenShifts = [];

                const modalTitle = document.getElementById('endDayModalTitle');
                if (modalTitle) modalTitle.textContent = isKm ? 'បិទបញ្ជីប្រចាំថ្ងៃ (End Day)' : 'End Day (Daily Z-Report)';

                if (openNotice) openNotice.style.display = 'none';
                if (fastCloseSec) fastCloseSec.style.display = 'none';
                if (summarySec) summarySec.style.display = 'block';
                if (signoffSec) signoffSec.style.display = 'block';
                if (notesGroup) notesGroup.style.display = 'block';

                const closedCount = res?.closed_count || 0;
                const shiftUsd = parseFloat(res?.shift_counted_usd || 0).toFixed(2);
                const shiftKhr = parseInt(res?.shift_counted_khr || 0).toLocaleString();

                const badge = document.getElementById('endDayShiftCountBadge');
                const usdEl = document.getElementById('endDayShiftCountedUsd');
                const khrEl = document.getElementById('endDayShiftCountedKhr');
                if (badge) badge.textContent = `${closedCount} Shift${closedCount === 1 ? '' : 's'}`;
                if (usdEl) usdEl.textContent = `$${shiftUsd}`;
                if (khrEl) khrEl.textContent = `${shiftKhr} ៛`;

                if (confirmBtn) {
                    confirmBtn.disabled = false;
                    confirmBtn.innerHTML = `<i class="fa-solid fa-lock mr-1"></i> <span id="btnConfirmEndDayText">${isKm ? 'បិទបញ្ជីថ្ងៃ (Close Day)' : 'Close Day (Z-Report)'}</span>`;
                }
            }
        } catch (err) {
            console.error('Failed to get open shifts:', err);
            if (confirmBtn) {
                confirmBtn.disabled = false;
                confirmBtn.innerHTML = `<i class="fa-solid fa-lock mr-1"></i> <span>បិទបញ្ជីថ្ងៃ (Close Day)</span>`;
            }
        }
    }

    static async handleEndDaySubmit() {
        if (this.isFastCloseMode) {
            return await this.handleFastCloseDaySubmit();
        }

        if (this.unfinishedOrdersCount > 0) {
            const chk = document.getElementById('chkConfirmCloseWithUnfinished');
            if (!chk || !chk.checked) {
                const warnMsg = (window.I18nManager && typeof window.I18nManager.t === 'function' && window.I18nManager.getLang() === 'km')
                    ? 'សូមគូសធីកប្រអប់បញ្ជាក់ដើម្បីបន្តការបិទបញ្ជីថ្ងៃ ទោះបីជានៅមានការបញ្ជាទិញមិនទាន់បញ្ចប់ក៏ដោយ'
                    : 'Please check the confirmation box to confirm closing the day despite unfinished orders.';
                alert(warnMsg);
                return;
            }
        }

        const pin = document.getElementById('endDayPin')?.value.trim() || '';
        const notes = document.getElementById('endDayNotes')?.value.trim() || '';
        const username = this.currentUser?.username || '';
        const btn = document.getElementById('btnConfirmEndDay');

        if (!pin || pin.length < 4) {
            alert('Please enter your 6-digit security PIN');
            return;
        }

        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i> Closing Day...`;
        }

        try {
            // Counted cash is 0, backend uses sum of completed shift counts automatically!
            const res = await PosApi.closeDayZReport(username, pin, 0, 0, notes);
            if (res && res.success) {
                document.getElementById('modalEndDay')?.classList.remove('open');
                this.isDayClosed = true;
                this.isDayLocked = true;
                const closerName = res.closed_by_name || res.manager_name || this.currentUser?.full_name || username;
                this.updateDayLockUI(true, `Sales are locked. Day closed by ${closerName}.`);

                // Print Daily Z-Report Slip directly on thermal printer
                if (res.slip && window.PosThermalPrinter && typeof PosThermalPrinter.printCloseDaySlip === 'function') {
                    PosThermalPrinter.printCloseDaySlip(res.slip);
                } else if (res.slip && typeof this.renderDailyCloseZReport === 'function') {
                    this.renderDailyCloseZReport(res.slip);
                    document.getElementById('modalReceipt')?.classList.add('open');
                }

                const diffMsg = (res.total_difference_usd !== undefined) ? ` Expected: $${parseFloat(res.expected_cash_usd || 0).toFixed(2)}, Shift Counted: $${parseFloat(res.counted_cash_usd || 0).toFixed(2)}, Diff: $${parseFloat(res.total_difference_usd || 0).toFixed(2)}.` : '';
                this.showAppAlert(`Daily Z-Report closed successfully! Register locked.${diffMsg} Printing report...`, 'success', 'Day Closed');
            } else {
                alert(res?.error || res?.message || 'Failed to close day');
            }
        } catch (err) {
            alert(err.data?.message || err.message || 'Failed to close day');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-lock mr-1"></i> <span id="btnConfirmEndDayText">បិទបញ្ជីថ្ងៃ (Close Day)</span>`;
            }
        }
    }

    static async handleFastCloseDaySubmit() {
        if (this.unfinishedOrdersCount > 0) {
            const chk = document.getElementById('chkConfirmCloseWithUnfinished');
            if (!chk || !chk.checked) {
                const warnMsg = (window.I18nManager && typeof window.I18nManager.t === 'function' && window.I18nManager.getLang() === 'km')
                    ? 'សូមគូសធីកប្រអប់បញ្ជាក់ដើម្បីបន្តការបិទបញ្ជីថ្ងៃ ទោះបីជានៅមានការបញ្ជាទិញមិនទាន់បញ្ចប់ក៏ដោយ'
                    : 'Please check the confirmation box to confirm closing the day despite unfinished orders.';
                alert(warnMsg);
                return;
            }
        }

        const shiftId = this.fastCloseShiftId || (this.activeShift?.id) || 0;
        const countUsd = parseFloat(document.getElementById('fastCloseCountUsd')?.value || 0);
        const countKhr = parseInt(document.getElementById('fastCloseCountKhr')?.value || 0);
        const pin = document.getElementById('endDayPin')?.value.trim() || '';
        const notes = document.getElementById('endDayNotes')?.value.trim() || '';
        const username = this.currentUser?.username || '';
        const btn = document.getElementById('btnConfirmEndDay');

        if (!shiftId) {
            alert('Cannot determine shift ID to close.');
            return;
        }

        if (!pin || pin.length < 4) {
            alert('Please enter your 6-digit security PIN');
            return;
        }

        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i> Closing Shift & Day...`;
        }

        try {
            const res = await PosApi.fastCloseDay(shiftId, username, pin, countUsd, countKhr, notes);
            if (res && res.success) {
                document.getElementById('modalEndDay')?.classList.remove('open');
                this.isDayClosed = true;
                this.isDayLocked = true;
                this.activeShift = null;
                if (typeof PosStorage !== 'undefined') {
                    PosStorage.clearShift();
                }

                const closerName = res.closed_by_name || this.currentUser?.full_name || username;
                this.updateDayLockUI(true, `Sales are locked. Day closed by ${closerName}.`);

                // 1. Print End Shift Slip
                if (res.shift_slip && window.PosThermalPrinter && typeof PosThermalPrinter.printEndShiftSlip === 'function') {
                    PosThermalPrinter.printEndShiftSlip(res.shift_slip);
                }

                // 2. Print Close Day Z-Report Slip
                if (res.close_slip && window.PosThermalPrinter && typeof PosThermalPrinter.printCloseDaySlip === 'function') {
                    setTimeout(() => {
                        PosThermalPrinter.printCloseDaySlip(res.close_slip);
                    }, 400);
                } else if (res.close_slip && typeof this.renderDailyCloseZReport === 'function') {
                    this.renderDailyCloseZReport(res.close_slip);
                    document.getElementById('modalReceipt')?.classList.add('open');
                }

                const diffMsg = (res.total_difference_usd !== undefined) ? ` Expected: $${parseFloat(res.expected_cash_usd || 0).toFixed(2)}, Counted: $${countUsd.toFixed(2)}, Diff: $${parseFloat(res.total_difference_usd || 0).toFixed(2)}.` : '';
                this.showAppAlert(`Shift ended and Daily Z-Report closed successfully! Register locked.${diffMsg} Printing slips...`, 'success', 'Shift & Day Closed');

                // Shift ended and day closed: automatically logout cashier after slips trigger
                setTimeout(() => this.handleLogout(), 3000);
            } else {
                alert(res?.error || res?.message || 'Failed to close shift and day');
            }
        } catch (err) {
            alert(err.data?.message || err.message || 'Failed to close shift and day');
        } finally {
            if (btn) {
                btn.disabled = false;
                const isKm = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km');
                btn.innerHTML = `<i class="fa-solid fa-lock mr-1"></i> <span id="btnConfirmEndDayText">${isKm ? 'បិទវេន & បិទបញ្ជីថ្ងៃ (End Shift & Close Day)' : 'End Shift & Close Day'}</span>`;
            }
        }
    }

    static openForceEndShiftModal() {
        const shifts = this.cachedOpenShifts || [];
        if (!shifts.length) {
            this.showAppAlert('No open shifts to force-end.', 'info', 'No Shifts');
            return;
        }
        const select = document.getElementById('forceEndShiftSelect');
        if (select) {
            select.innerHTML = shifts.map(s => `<option value="${s.id}">Shift #${s.id} - ${PosUtils.escapeHtml(s.cashier_name)} (Started: ${s.started_at})</option>`).join('');
        }
        const radioUncounted = document.querySelector('input[name="forceEndCountOption"][value="uncounted"]');
        if (radioUncounted) radioUncounted.checked = true;
        const countInputs = document.getElementById('forceEndCountInputs');
        if (countInputs) countInputs.style.display = 'none';

        const usd = document.getElementById('forceEndCountUsd');
        const khr = document.getElementById('forceEndCountKhr');
        const reason = document.getElementById('forceEndReason');
        const mgrUser = document.getElementById('forceEndMgrUsername');
        const mgrPin = document.getElementById('forceEndMgrPin');

        if (usd) usd.value = '';
        if (khr) khr.value = '';
        if (reason) reason.value = '';
        if (mgrUser) mgrUser.value = this.currentUser?.username || '';
        if (mgrPin) mgrPin.value = '';

        document.getElementById('modalForceEndShift')?.classList.add('open');
    }

    static async handleForceEndShiftSubmit() {
        const shiftId = parseInt(document.getElementById('forceEndShiftSelect')?.value || 0);
        const countOpt = document.querySelector('input[name="forceEndCountOption"]:checked')?.value || 'uncounted';
        const isUncounted = (countOpt === 'uncounted');
        const countedUsd = isUncounted ? 0 : parseFloat(document.getElementById('forceEndCountUsd')?.value || 0);
        const countedKhr = isUncounted ? 0 : parseInt(document.getElementById('forceEndCountKhr')?.value || 0);
        const reason = document.getElementById('forceEndReason')?.value.trim() || '';
        const mgrUser = document.getElementById('forceEndMgrUsername')?.value.trim() || this.currentUser?.username || '';
        const mgrPin = document.getElementById('forceEndMgrPin')?.value.trim() || '';
        const btn = document.getElementById('btnSubmitForceEnd');

        if (!shiftId) {
            alert('Please select a shift to force-end.');
            return;
        }
        if (!reason) {
            alert('Please provide a written reason for force-ending this shift.');
            return;
        }
        if (!mgrPin || mgrPin.length < 4) {
            alert('Please enter manager PIN.');
            return;
        }

        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i> Force-Ending...`;
        }

        try {
            const res = await PosApi.call('force_end_shift', {
                shift_id: shiftId,
                manager_username: mgrUser,
                manager_pin: mgrPin,
                reason: reason,
                is_uncounted: isUncounted ? 1 : 0,
                counted_cash_usd: countedUsd,
                counted_cash_khr: countedKhr
            });

            if (res && res.success) {
                document.getElementById('modalForceEndShift')?.classList.remove('open');
                this.showAppAlert(`Shift #${shiftId} successfully force-ended by manager.`, 'success', 'Shift Ended');
                // Refresh End Day modal
                this.showEndDayModal();
            } else {
                alert(res?.error || res?.message || 'Failed to force-end shift');
            }
        } catch (err) {
            alert(err.data?.message || err.message || 'Failed to force-end shift');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-lock mr-1"></i> <span>Force-End Shift</span>`;
            }
        }
    }

    // 2. Manager / User PIN Window
    static requestManagerPin(title, subtitle, onVerifiedCallback, purpose = '') {
        this.managerPinCallback = onVerifiedCallback;
        this.managerPinPurpose = purpose;
        this.mgrPinInput = '';

        const modal = document.getElementById('modalManagerPin');
        if (!modal) return;
        const tEl = document.getElementById('managerPinTitle');
        const sEl = document.getElementById('managerPinSubtitle');
        const uInp = document.getElementById('managerPinUsername');
        const errEl = document.getElementById('mgrPinError');

        if (tEl) tEl.textContent = title || 'Authorization Required';
        if (sEl) sEl.textContent = subtitle || 'Enter 6-digit PIN to authorize this action.';

        const curRole = (this.currentUser?.role || '').toLowerCase();
        if (curRole === 'manager' || curRole === 'owner' || curRole === 'admin' || curRole === 'system_admin' || (purpose === 'close_day' && this.currentUser?.username)) {
            if (uInp) uInp.value = this.currentUser.username;
        } else {
            if (uInp) uInp.value = '';
        }

        if (errEl) {
            errEl.textContent = '';
            errEl.style.display = 'none';
        }

        this.updateMgrPinDots();
        modal.classList.add('open');
    }

    static updateMgrPinDots() {
        const dots = document.querySelectorAll('#mgrPinDots .pin-dot');
        dots.forEach((dot, idx) => {
            dot.classList.toggle('filled', idx < this.mgrPinInput.length);
        });
    }

    static async handleConfirmMgrPin() {
        const uInp = document.getElementById('managerPinUsername');
        const errEl = document.getElementById('mgrPinError');
        const username = uInp?.value.trim() || '';
        const pin = this.mgrPinInput;
        const btn = document.getElementById('btnConfirmMgrPin');

        if (!username) {
            if (errEl) {
                errEl.textContent = 'Username is required.';
                errEl.style.display = 'block';
            }
            return;
        }
        if (!pin || pin.length !== 6) {
            if (errEl) {
                errEl.textContent = 'Please enter 6-digit PIN.';
                errEl.style.display = 'block';
            }
            return;
        }

        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Verifying...`;

        try {
            const res = await PosApi.verifyManagerPin(username, pin, this.managerPinPurpose || '');
            if (res && res.success && res.manager) {
                document.getElementById('modalManagerPin')?.classList.remove('open');
                const mgr = {
                    id: res.manager.manager_id || res.manager.id,
                    username: res.manager.username || username,
                    full_name: res.manager.manager_name || res.manager.full_name || username,
                    role: res.manager.manager_role || res.manager.role,
                    pin: pin
                };
                const cb = this.managerPinCallback;
                this.managerPinCallback = null;
                this.managerPinPurpose = '';
                this.mgrPinInput = '';
                if (typeof cb === 'function') {
                    await cb(mgr);
                }
            } else {
                throw new Error(res?.error || 'Verification failed');
            }
        } catch (err) {
            if (errEl) {
                errEl.textContent = err.data?.message || err.message || 'Invalid manager username or PIN.';
                errEl.style.display = 'block';
            }
            this.mgrPinInput = '';
            this.updateMgrPinDots();
        } finally {
            btn.disabled = false;
            btn.innerHTML = `អនុញ្ញាត (Authorize)`;
        }
    }

    // 3. Day Lock
    static async checkDayLockStatus() {
        try {
            const res = await PosApi.getDayLockStatus();
            this.isDayLocked = !!res?.is_locked;
            this.updateDayLockUI(this.isDayLocked, res?.message || 'Sales are locked. Day has been closed.');
        } catch (err) {
            console.warn('Could not fetch day lock status:', err);
        }
    }

    static updateDayLockUI(isLocked, message = '') {
        const lockedState = isLocked || this.isViewOnly;
        const banner = document.getElementById('posDayLockBanner');
        const bannerText = document.getElementById('posDayLockText');
        const payBtn = document.getElementById('btnOpenCheckout') || document.getElementById('btnOpenPaymentModal');

        const effectiveMsg = this.isViewOnly
            ? 'View-Only Mode — Today is closed. Sales will open again tomorrow.'
            : (message || 'Today is closed. Sales will open again tomorrow.');

        if (banner) {
            banner.style.display = lockedState ? 'flex' : 'none';
            if (bannerText) bannerText.textContent = effectiveMsg;
        }

        if (payBtn) {
            if (lockedState) {
                payBtn.disabled = true;
                payBtn.classList.remove('is-active');
                payBtn.classList.add('is-disabled');
                payBtn.style.opacity = '0.5';
                payBtn.style.pointerEvents = 'none';
                payBtn.innerHTML = `
                    <span class="btn-checkout-content">
                        <i class="fa-solid fa-lock checkout-btn-icon"></i>
                        <span class="checkout-btn-text">${this.isViewOnly ? 'View-Only (Day Closed)' : 'Sales Locked'}</span>
                    </span>
                `;
                const helperText = document.getElementById('checkoutHelperText');
                if (helperText) {
                    helperText.style.display = 'flex';
                    helperText.innerHTML = `<i class="fa-solid fa-lock"></i> <span>${this.escapeHtml(effectiveMsg)}</span>`;
                }
            } else if (!this.activeShift && this.currentUser?.role === 'cashier') {
                this.updateShiftRegisterBlocked(true);
            } else {
                payBtn.style.opacity = '1';
                payBtn.style.pointerEvents = '';
                this.updateCheckoutButtonState();
            }
        }
    }

    // 4. Offline Manual Mode Banner (Requirement 5)
    static lastSyncSuccessTime = Date.now();

    static updateOfflineManualBanner() {
        const banner = document.getElementById('offlineManualModeBanner');
        const elapsed = Date.now() - (this.lastSyncSuccessTime || Date.now());
        const isExpired = elapsed > 60000;
        const shouldShow = (!this.isOnline || !navigator.onLine || isExpired);
        if (banner) {
            banner.style.display = shouldShow ? 'flex' : 'none';
        }

        // Requirement 5: If connection is lost (>60s or offline), hide wait times
        if (shouldShow) {
            document.querySelectorAll('.service-wait-time-badge').forEach(el => el.style.display = 'none');
            const cartWaitRow = document.getElementById('cartWaitTimeRow');
            if (cartWaitRow) cartWaitRow.style.display = 'none';
        } else {
            this.updateWaitTimesUI();
        }
    }

    // 5. Stock Override
    static addOverrideProductToCart(prod, mgr) {
        const exchangeRate = this.getExchangeRate();
        const priceUsd = parseFloat(prod.price_usd || 0);
        const priceKhr = prod.price_khr ? parseInt(prod.price_khr) : Math.round(priceUsd * exchangeRate);
        const type = (prod.category === 'spare_part' || prod.category === 'oil_filter') ? 'spare_part' : 'product';

        this.cart.push({
            type,
            service_id: null,
            product_id: prod.id,
            name_en: prod.name_en,
            name_km: prod.name_km,
            price_usd: priceUsd,
            price_khr: priceKhr,
            qty: 1,
            manager_override: true,
            manager_username: mgr.username,
            manager_pin: mgr.pin
        });

        this.renderCart();
        this.showToastNotice(`Item added via Manager Override (${mgr.full_name})`, 'success');
    }

    // 6. Slip Photo Capture in Payment Modal
    static setupSlipPhotoHandlers() {
        const fileInp = document.getElementById('bankSlipFileInput');
        const triggerBtn = document.getElementById('btnTriggerSlipCapture');
        const removeBtn = document.getElementById('btnRemoveSlipPhoto');
        const previewContainer = document.getElementById('bankSlipPreviewContainer');
        const previewImg = document.getElementById('bankSlipPreviewImg');

        triggerBtn?.addEventListener('click', () => {
            fileInp?.click();
        });

        fileInp?.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = (loadEvt) => {
                PosApp.currentBankSlipBase64 = loadEvt.target.result;
                if (previewImg) previewImg.src = loadEvt.target.result;
                if (previewContainer) previewContainer.style.display = 'block';
                if (triggerBtn) triggerBtn.style.display = 'none';
            };
            reader.readAsDataURL(file);
        });

        removeBtn?.addEventListener('click', () => {
            PosApp.currentBankSlipBase64 = null;
            if (fileInp) fileInp.value = '';
            if (previewImg) previewImg.src = '';
            if (previewContainer) previewContainer.style.display = 'none';
            if (triggerBtn) triggerBtn.style.display = 'inline-flex';
        });
    }

    // 7. Spot Cash Audit
    static showSpotAuditOverlay() {
        const overlay = document.getElementById('overlaySpotAudit');
        if (!overlay) return;
        const usdInp = document.getElementById('spotAuditUsd');
        const khrInp = document.getElementById('spotAuditKhr');
        const mgrUserInp = document.getElementById('spotAuditMgrUser');
        const mgrPinInp = document.getElementById('spotAuditMgrPin');
        const notesInp = document.getElementById('spotAuditNotes');

        if (usdInp) usdInp.value = '';
        if (khrInp) khrInp.value = '';
        const curRole = (this.currentUser?.role || '').toLowerCase();
        if (curRole === 'manager' || curRole === 'owner') {
            if (mgrUserInp) mgrUserInp.value = this.currentUser.username;
        } else {
            if (mgrUserInp) mgrUserInp.value = '';
        }
        if (mgrPinInp) mgrPinInp.value = '';
        if (notesInp) notesInp.value = '';

        overlay.style.display = 'flex';
    }

    static async handleSpotAuditSubmit() {
        const usdInp = document.getElementById('spotAuditUsd');
        const khrInp = document.getElementById('spotAuditKhr');
        const mgrUserInp = document.getElementById('spotAuditMgrUser');
        const mgrPinInp = document.getElementById('spotAuditMgrPin');
        const notesInp = document.getElementById('spotAuditNotes');
        const btn = document.getElementById('btnSubmitSpotAudit');

        const countedUsd = parseFloat(usdInp?.value || 0);
        const countedKhr = parseInt(khrInp?.value || 0);
        const mgrUser = mgrUserInp?.value.trim() || '';
        const mgrPin = mgrPinInp?.value.trim() || '';
        const notes = notesInp?.value.trim() || '';

        if (!mgrUser) {
            alert('Manager username is required for spot audit');
            return;
        }
        if (!mgrPin || mgrPin.length !== 6) {
            alert('Manager 6-digit PIN is required');
            return;
        }

        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Submitting Audit...`;

        try {
            const res = await PosApi.conductSpotAudit({
                cashierId: this.currentUser?.id,
                countedCashUsd: countedUsd,
                countedCashKhr: countedKhr,
                managerUsername: mgrUser,
                managerPin: mgrPin,
                notes
            });
            if (res && res.success) {
                document.getElementById('overlaySpotAudit').style.display = 'none';
                this.showAppAlert(`Drawer counted and verified by Manager ${res.manager_name || mgrUser}. Recorded into audit log.`, 'success', 'Spot Audit Completed');
            } else {
                alert(res?.error || 'Spot audit failed');
            }
        } catch (err) {
            alert(err.message || 'Spot audit failed');
        } finally {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-check mr-1"></i> <span>បញ្ជូនលទ្ធផលរាប់ (Submit Audit)</span>`;
        }
    }

    // ========================================================
    // SHOP FLOOR CONTROLS & LIVE STREAMS (Requirements 1, 4, 5)
    // ========================================================

    static renderBayStatusStrip(bays, washQueue = [], techQueue = []) {
        const stripChips = document.getElementById('stripBayChips');
        const countEl = document.getElementById('stripWaitingCount');
        if (!stripChips) return;

        const totalWaiting = (washQueue?.length || 0) + (techQueue?.length || 0);
        if (countEl) countEl.textContent = totalWaiting;

        if (!Array.isArray(bays) || bays.length === 0) {
            stripChips.innerHTML = `<span style="font-size: 0.75rem; color: var(--text-muted);">No bays available</span>`;
            return;
        }

        let html = '';
        bays.forEach(bay => {
            const isFree = (bay.status === 'free');
            const isTech = (bay.bay_type === 'oil' || bay.bay_type === 'oil_change');
            const statusClass = isFree ? 'free' : 'busy';
            const plate = isFree ? 'Free' : (bay.plate_number || 'Busy');

            html += `
                <div class="bay-chip ${statusClass} ${isTech ? 'tech' : ''}">
                    <span class="bay-chip-dot"></span>
                    <span class="bay-chip-name">${this.escapeHtml(bay.bay_name)}:</span>
                    <strong>${this.escapeHtml(plate)}</strong>
                </div>
            `;
        });

        stripChips.innerHTML = html;
    }

    static async handleReceiptCustomerArrived() {
        const ord = this.lastCreatedOrderRecord || this.currentReceiptOrder || this.lastCompletedOrder;
        if (!ord || !ord.id) return;

        const btn = document.getElementById('btnReceiptCustomerArrived');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i> Marking...`;
        }

        try {
            const res = await PosApi.markCustomerArrived(ord.id, ord.plate_number || '');
            if (res && res.success) {
                if (btn) {
                    btn.classList.remove('btn-success');
                    btn.classList.add('btn-secondary');
                    btn.innerHTML = `<i class="fa-solid fa-check mr-1 text-success"></i> Customer Arrived`;
                }
                this.showToastNotice(res.message || 'Customer marked arrived. Car joined queue.', 'success');
                this.playChimeSound();
                await this.fetchBaysAndQueue(true);
            } else {
                throw new Error(res?.message || 'Could not mark arrived');
            }
        } catch (e) {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `<i class="fa-solid fa-car-on mr-1"></i> Customer Arrived`;
            }
            this.showAppAlert(e.data?.message || e.message || 'Failed to mark customer arrived');
        }
    }

    static _audioCtx = null;
    static playChimeSound() {
        try {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            if (!AudioContext) return;
            if (!this._audioCtx) {
                this._audioCtx = new AudioContext();
            }
            if (this._audioCtx.state === 'suspended') {
                this._audioCtx.resume();
            }
            const ctx = this._audioCtx;
            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const osc2 = ctx.createOscillator();
            const gain = ctx.createGain();

            osc.type = 'sine';
            osc.frequency.setValueAtTime(587.33, now); // D5
            osc.frequency.exponentialRampToValueAtTime(880, now + 0.15); // A5

            osc2.type = 'triangle';
            osc2.frequency.setValueAtTime(880, now + 0.15);

            gain.gain.setValueAtTime(0.25, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);

            osc.connect(gain);
            osc2.connect(gain);
            gain.connect(ctx.destination);

            osc.start(now);
            osc.stop(now + 0.6);
            osc2.start(now + 0.15);
            osc2.stop(now + 0.6);
        } catch (e) {
            console.warn('Audio chime playback error:', e);
        }
    }

    static lastUnreadCount = 0;
    static async pollNotifications() {
        try {
            const res = await PosApi.getNotifications(this.currentUser?.id);
            if (res && res.success) {
                const count = parseInt(res.unread_count || 0);
                const badge = document.getElementById('notifBadge');
                if (badge) {
                    badge.textContent = count;
                    badge.style.display = count > 0 ? 'flex' : 'none';
                }

                if (count > this.lastUnreadCount && this.lastUnreadCount !== 0) {
                    this.playChimeSound();
                }
                this.lastUnreadCount = count;

                // Requirement 1 & 2: Check for system updates (prices, users, permissions)
                if (res.system_revision && res.system_revision.hash) {
                    await this.handleSystemRevisionCheck(res.system_revision);
                }

                // Render notification items in list
                const list = document.getElementById('notificationList');
                if (list) {
                    const notifs = res.notifications || [];
                    if (notifs.length === 0) {
                        list.innerHTML = `<div class="notification-empty">No notifications</div>`;
                    } else {
                        let html = '';
                        notifs.forEach(n => {
                            const isUnread = (!n.is_read || n.is_read === '0');
                            html += `
                                <div class="notification-item ${isUnread ? 'unread' : ''}" onclick="PosApp.handleMarkNotifRead(${n.id})">
                                    <div class="notification-item-icon">
                                        <i class="fa-solid fa-bell"></i>
                                    </div>
                                    <div class="notification-item-content">
                                        <div class="notification-item-title">${this.escapeHtml(n.title_en || n.title_km || 'Notification')}</div>
                                        <div class="notification-item-message">${this.escapeHtml(n.message_en || n.message_km || '')}</div>
                                        <div class="notification-item-time">${n.created_at || ''}</div>
                                    </div>
                                </div>
                            `;
                        });
                        list.innerHTML = html;
                    }
                }
            }
        } catch (e) {
            console.warn('Notification poll error:', e);
        }
    }

    static async handleMarkAllNotifsRead() {
        try {
            await PosApi.markAllNotificationsRead();
            this.lastUnreadCount = 0;
            const badge = document.getElementById('notifBadge');
            if (badge) badge.style.display = 'none';
            document.querySelectorAll('.notification-item.unread').forEach(el => el.classList.remove('unread'));
        } catch (e) {
            console.warn('Mark all notifs read error:', e);
        }
    }

    static async handleMarkNotifRead(notificationId) {
        try {
            const res = await PosApi.markNotificationRead(notificationId);
            if (res && res.success) {
                const count = parseInt(res.unread_count || 0);
                this.lastUnreadCount = count;
                const badge = document.getElementById('notifBadge');
                if (badge) {
                    badge.textContent = count;
                    badge.style.display = count > 0 ? 'flex' : 'none';
                }
            }
        } catch (e) {
            console.warn('Mark notif read error:', e);
        }
    }

    // ========================================================
    // SYSTEM UPDATE NOTICE & CART PRICE CHANGES (REQUIREMENTS 1 & 2)
    // ========================================================
    static lastSystemRevision = null;
    static isHandlingSystemUpdate = false;
    static pendingPriceChangesQueue = [];

    static async handleSystemRevisionCheck(newRev) {
        if (!newRev || !newRev.hash) return;

        // Initialize on first poll without firing alert
        if (this.lastSystemRevision === null) {
            this.lastSystemRevision = newRev.hash;
            return;
        }

        // If revision hasn't changed, do nothing
        if (this.lastSystemRevision === newRev.hash) {
            return;
        }

        if (this.isHandlingSystemUpdate) return;
        this.isHandlingSystemUpdate = true;

        try {
            console.log('System revision updated in back office:', newRev.hash);
            this.lastSystemRevision = newRev.hash;

            // 1. Show small message for a few seconds (Requirement 1)
            const updateMsg = I18nManager.t('systemUpdateNotice') || 'System update: prices or permissions have been updated';
            this.showToastNotice(updateMsg, 'info');

            // 2. Fetch new catalog / permissions / prices from back office
            const newCatalogData = await PosApi.syncCatalog();
            if (newCatalogData && newCatalogData.success) {
                // Update local storage catalog and settings
                PosStorage.setCatalog(newCatalogData, newCatalogData.synced_at || new Date().toISOString());

                // Update current user permissions if returned
                if (newRev.user_permissions && this.currentUser) {
                    this.currentUser.permissions = newRev.user_permissions;
                    PosStorage.setUser(this.currentUser);
                }

                // Update catalog UI for next sale (without losing cart)
                this.renderCategories();
                this.renderCatalog();
                this.populateCrewDropdowns();

                // 3. Requirement 2: Check if cart ALREADY holds an item whose price changed
                this.checkCartPriceChanges(newCatalogData);
            }
        } catch (e) {
            console.warn('Error handling system update:', e);
        } finally {
            this.isHandlingSystemUpdate = false;
        }
    }

    static checkCartPriceChanges(newCatalogData) {
        if (!Array.isArray(this.cart) || this.cart.length === 0) return;

        const matrix = newCatalogData.pricing_matrix || {};
        const vtype = this.selectedVehicleType || 'small_car';
        const exchangeRate = this.getExchangeRate();

        this.pendingPriceChangesQueue = [];

        this.cart.forEach((item, index) => {
            if (item.is_member_benefit || item.is_upsell) return;
            let newPriceUsd = null;
            if (item.type === 'service') {
                const pObj = matrix[item.service_id || item.id]?.[vtype];
                if (pObj !== undefined) {
                    newPriceUsd = (typeof pObj === 'number') ? pObj : (pObj.usd || 0);
                }
            } else {
                const prod = (newCatalogData.products || []).find(p => p.id == (item.product_id || item.id));
                if (prod) {
                    newPriceUsd = parseFloat(prod.price_usd || 0);
                }
            }

            if (newPriceUsd !== null && Math.abs(item.price_usd - newPriceUsd) > 0.001) {
                this.pendingPriceChangesQueue.push({
                    cartIndex: index,
                    item: item,
                    oldPriceUsd: item.price_usd,
                    oldPriceKhr: item.price_khr,
                    newPriceUsd: newPriceUsd,
                    newPriceKhr: Math.round(newPriceUsd * exchangeRate)
                });
            }
        });

        if (this.pendingPriceChangesQueue.length > 0) {
            this.showNextCartPriceChangeModal();
        }
    }

    static showNextCartPriceChangeModal() {
        const modal = document.getElementById('modalCartPriceChange');
        if (!modal) return;

        if (!this.pendingPriceChangesQueue || this.pendingPriceChangesQueue.length === 0) {
            modal.classList.remove('open');
            return;
        }

        const change = this.pendingPriceChangesQueue[0];
        const nameEl = document.getElementById('priceChangeItemName');
        const oldPriceEl = document.getElementById('priceChangeOldPrice');
        const newPriceEl = document.getElementById('priceChangeNewPrice');

        const isKm = (I18nManager.getLang() === 'km');
        const displayName = isKm ? (change.item.name_km || change.item.name_en) : (change.item.name_en || change.item.name_km);

        if (nameEl) nameEl.textContent = displayName;
        if (oldPriceEl) oldPriceEl.textContent = `$${change.oldPriceUsd.toFixed(2)} (${change.oldPriceKhr.toLocaleString()} ៛)`;
        if (newPriceEl) newPriceEl.textContent = `$${change.newPriceUsd.toFixed(2)} (${change.newPriceKhr.toLocaleString()} ៛)`;

        modal.classList.add('open');
    }

    static handleAcceptPriceChange() {
        if (!this.pendingPriceChangesQueue || this.pendingPriceChangesQueue.length === 0) {
            const modal = document.getElementById('modalCartPriceChange');
            if (modal) modal.classList.remove('open');
            return;
        }

        const change = this.pendingPriceChangesQueue.shift();
        if (change && this.cart[change.cartIndex]) {
            this.cart[change.cartIndex].price_usd = change.newPriceUsd;
            this.cart[change.cartIndex].price_khr = change.newPriceKhr;
            this.renderCart();
            const msg = `Updated price for ${change.item.name_en || 'item'} to $${change.newPriceUsd.toFixed(2)}`;
            this.showToastNotice(msg, 'success');
        }

        this.showNextCartPriceChangeModal();
    }

    static handleRejectPriceChange() {
        if (!this.pendingPriceChangesQueue || this.pendingPriceChangesQueue.length === 0) {
            const modal = document.getElementById('modalCartPriceChange');
            if (modal) modal.classList.remove('open');
            return;
        }

        const change = this.pendingPriceChangesQueue.shift();
        if (change) {
            const msg = `Kept current price ($${change.oldPriceUsd.toFixed(2)}) for ${change.item.name_en || 'item'}`;
            this.showToastNotice(msg, 'info');
        }

        this.showNextCartPriceChangeModal();
    }

    static currentWaitData = null;
    static _dismissedOver45Key = '';
    static selectedApptSlot = null;

    static getCartFingerprint() {
        return this.cart.map(i => `${i.id || i.service_id || i.product_id}_${i.qty}`).join('|') + '_' + (this.selectedVehicleType || '');
    }

    // ========================================================
    // WAIT TIMES ENGINE (AUTHORITATIVE BACK OFFICE)
    // ========================================================
    static async fetchWaitTimes() {
        if (!this.isOnline || !navigator.onLine) return;
        const serviceIds = this.cart.filter(i => i.type === 'service').map(i => i.service_id || i.id);
        const vtype = this.selectedVehicleType || 'sedan';
        try {
            const res = await PosApi.getWaitTimes(serviceIds, vtype);
            if (res && res.success) {
                this.currentWaitData = res;
                this.updateWaitTimesUI();
            }
        } catch (e) {
            console.warn('Failed to fetch wait times from back office:', e);
        }
    }

    static updateWaitTimesUI() {
        const elapsed = Date.now() - (this.lastSyncSuccessTime || Date.now());
        const isOffline = (!this.isOnline || !navigator.onLine || elapsed > 60000);
        if (isOffline) {
            document.querySelectorAll('.service-wait-time-badge').forEach(el => el.style.display = 'none');
            const cartWaitRow = document.getElementById('cartWaitTimeRow');
            if (cartWaitRow) cartWaitRow.style.display = 'none';
            return;
        }

        const waitData = this.currentWaitData;
        if (!waitData) return;

        const isKm = (I18nManager.getLang() === 'km');

        // 1. Update service card wait badges
        const servicesMap = waitData.services_wait || waitData.services;
        if (servicesMap) {
            Object.entries(servicesMap).forEach(([svcId, sData]) => {
                const badges = document.querySelectorAll(`.service-wait-time-badge[data-service-id="${svcId}"]`);
                const txt = isKm ? (sData.wait_text_km || sData.wait_text_en) : sData.wait_text_en;
                badges.forEach(b => {
                    b.innerHTML = `<i class="fa-regular fa-clock"></i> ${PosApp.escapeHtml(txt)}`;
                    b.style.display = 'inline-flex';
                });
            });
        }

        // 2. Update cart wait time row
        const cartWaitRow = document.getElementById('cartWaitTimeRow');
        const cartWaitBadge = document.getElementById('cartWaitTimeBadge');
        const cartLongWaitBanner = document.getElementById('cartLongWaitBanner');
        const cartLongWaitMins = document.getElementById('cartLongWaitMins');
        const hasServicesInCart = this.cart.some(it => it.type === 'service');

        if (cartWaitRow && cartWaitBadge && waitData.cart_wait && hasServicesInCart) {
            const cWait = waitData.cart_wait;
            const txt = isKm ? (cWait.wait_text_km || cWait.wait_text_en) : cWait.wait_text_en;
            cartWaitBadge.innerHTML = `<i class="fa-regular fa-clock"></i> ${PosApp.escapeHtml(txt)}`;
            cartWaitRow.style.display = 'flex';

            // 3. Long wait notice banner in cart (Proposal 1 & 2: Compare only queue wait, show only queue wait, non-blocking banner)
            const isOver = !!(cWait.is_over_threshold ?? cWait.is_over_45);
            const queueMins = cWait.queue_wait_minutes ?? cWait.wait_minutes;
            if (isOver && !this.isLongWaitBannerDismissed && cartLongWaitBanner) {
                if (cartLongWaitMins) cartLongWaitMins.textContent = `${queueMins} min`;
                cartLongWaitBanner.style.display = 'flex';
            } else if (cartLongWaitBanner) {
                cartLongWaitBanner.style.display = 'none';
            }
        } else {
            if (cartWaitRow) cartWaitRow.style.display = 'none';
            if (cartLongWaitBanner) cartLongWaitBanner.style.display = 'none';
        }
    }

    static dismissLongWaitBanner() {
        this.isLongWaitBannerDismissed = true;
        const banner = document.getElementById('cartLongWaitBanner');
        if (banner) banner.style.display = 'none';
    }

    static openLongWaitWarning(waitMins) {
        // Obsolete blocking modal suppressed in favor of non-blocking cart banner
        const modal = document.getElementById('modalLongWaitWarning');
        const span = document.getElementById('longWaitMinsText');
        if (span) span.textContent = `${waitMins} min`;
    }

    // ========================================================
    // STALE ORDERS REVIEW (Proposal 4)
    // ========================================================
    static async checkStaleOrders() {
        const banner = document.getElementById('staleOrdersQueueBanner');
        const textEl = document.getElementById('staleOrdersQueueText');
        if (!banner) return;
        try {
            const res = await PosApi.call('get_stale_orders');
            const stale = res?.stale_orders || [];
            const count = res?.count ?? stale.length;
            const isKm = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km');
            if (count > 0) {
                if (textEl) {
                    textEl.textContent = isKm
                        ? `មានការបញ្ជាទិញរង់ចាំចាស់ចំនួន ${count} ពីថ្ងៃមុនមិនទាន់បានចូលបន្ទប់លាងទេ។`
                        : `There are ${count} old waiting order(s) from previous days not in a bay.`;
                }
                banner.style.display = 'flex';
            } else {
                banner.style.display = 'none';
            }
        } catch (e) {
            console.warn('Failed to check stale orders:', e);
            banner.style.display = 'none';
        }
    }

    static async openStaleOrdersModal() {
        const modal = document.getElementById('modalStaleOrdersReview');
        const container = document.getElementById('staleOrdersListContainer');
        if (!modal) return;
        modal.classList.add('open');
        if (container) {
            container.innerHTML = '<div style="text-align: center; padding: 2rem; color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Loading old orders...</div>';
        }
        try {
            const res = await PosApi.call('get_stale_orders');
            const stale = res?.stale_orders || [];
            if (!container) return;
            if (stale.length === 0) {
                container.innerHTML = '<div style="text-align: center; padding: 2rem; color: var(--text-muted);"><i class="fa-solid fa-check-circle text-success mr-1"></i> No old waiting orders found.</div>';
                return;
            }
            const isKm = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km');
            let html = '';
            stale.forEach(ord => {
                const isPaid = (ord.payment_status === 'paid');
                const canComplete = !!ord.can_complete;
                const statusBadge = isPaid 
                    ? '<span class="badge badge-success" style="background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; padding: 2px 6px; border-radius: 4px; font-weight: 700;">Paid ($' + parseFloat(ord.total_usd || 0).toFixed(2) + ')</span>'
                    : '<span class="badge badge-warning" style="background: #fffbeb; color: #92400e; border: 1px solid #fde68a; padding: 2px 6px; border-radius: 4px; font-weight: 700;">Unpaid ($' + parseFloat(ord.total_usd || 0).toFixed(2) + ')</span>';

                const completeBtn = canComplete
                    ? `<button type="button" class="btn btn-sm btn-success" style="font-weight: 700;" onclick="PosApp.completeStaleOrderPrompt(${ord.id}, '${PosApp.escapeHtml(ord.order_number)}')">
                        <i class="fa-solid fa-check mr-1"></i> ${isKm ? 'សម្គាល់ថាបានបញ្ចប់' : 'Mark Complete'}
                       </button>`
                    : `<button type="button" class="btn btn-sm btn-outline" disabled title="${isKm ? 'អាចបញ្ចប់បានតែការបញ្ជាទិញដែលបានបង់ប្រាក់រួចប៉ុណ្ណោះ' : 'Only paid orders can be marked complete'}" style="opacity: 0.5; font-size: 0.75rem;">
                        <i class="fa-solid fa-lock mr-1"></i> ${isKm ? 'មិនទាន់បង់ប្រាក់ (Unpaid)' : 'Unpaid (Cancel only)'}
                       </button>`;

                html += `
                    <div class="stale-order-row">
                        <div class="stale-order-info">
                            <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 3px;">
                                <strong style="color: var(--text-main); font-size: 0.9rem;">#${PosApp.escapeHtml(ord.order_number)}</strong>
                                ${statusBadge}
                                <span style="font-size: 0.75rem; color: var(--text-muted);"><i class="fa-regular fa-clock mr-1"></i>${PosApp.escapeHtml(ord.created_at)}</span>
                            </div>
                            <div style="font-size: 0.82rem; color: var(--text-main);">
                                <i class="fa-solid fa-car mr-1 text-muted"></i> <strong>${PosApp.escapeHtml(ord.plate_number || 'No Plate')}</strong>
                                • ${PosApp.escapeHtml(ord.customer_name || 'Guest')}
                                • <span style="color: var(--text-muted);">${PosApp.escapeHtml(ord.service_names || 'Wash Service')}</span>
                            </div>
                        </div>
                        <div class="stale-order-actions">
                            <button type="button" class="btn btn-sm btn-outline-danger" style="font-weight: 700;" onclick="PosApp.cancelStaleOrderPrompt(${ord.id}, '${PosApp.escapeHtml(ord.order_number)}')">
                                <i class="fa-solid fa-ban mr-1"></i> ${isKm ? 'បោះបង់ (មានមូលហេតុ)' : 'Cancel with reason'}
                            </button>
                            ${completeBtn}
                        </div>
                    </div>
                `;
            });
            container.innerHTML = html;
        } catch (e) {
            console.error('Error loading stale orders for modal:', e);
            if (container) {
                container.innerHTML = `<div class="alert alert-danger" style="padding: 0.75rem;">${PosApp.escapeHtml(e.message || 'Failed to load stale orders')}</div>`;
            }
        }
    }

    static async cancelStaleOrderPrompt(orderId, orderNum) {
        const isKm = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km');
        const reason = prompt(isKm ? `សូមបញ្ចូលមូលហេតុនៃការបោះបង់ការបញ្ជាទិញ #${orderNum}៖` : `Enter cancellation reason for order #${orderNum}:`);
        if (reason === null) return;
        const cleanReason = (reason || '').trim();
        if (cleanReason.length < 3) {
            alert(isKm ? 'សូមបញ្ចូលមូលហេតុយ៉ាងតិច ៣ តួអក្សរ' : 'A written cancellation reason is required (at least 3 characters).');
            return;
        }
        try {
            const res = await PosApi.call('cancel_order', { order_id: orderId, reason: cleanReason });
            if (res && res.success) {
                alert(isKm ? `ការបញ្ជាទិញ #${orderNum} ត្រូវបានបោះបង់ដោយជោគជ័យ។` : `Order #${orderNum} cancelled successfully.`);
                await this.openStaleOrdersModal();
                await this.renderJobQueue();
            } else {
                alert(res?.error || res?.message || 'Failed to cancel order.');
            }
        } catch (e) {
            alert(e.message || 'Failed to cancel order.');
        }
    }

    static async completeStaleOrderPrompt(orderId, orderNum) {
        const isKm = (typeof I18nManager !== 'undefined' && I18nManager.getLang() === 'km');
        const pin = prompt(isKm ? `សូមបញ្ចូលលេខកូដសម្ងាត់អ្នកគ្រប់គ្រង (Manager PIN) ដើម្បីបញ្ចប់ #${orderNum}៖` : `Enter Manager PIN to mark order #${orderNum} as complete:`);
        if (pin === null) return;
        const cleanPin = (pin || '').trim();
        if (!cleanPin) {
            alert(isKm ? 'លេខកូដសម្ងាត់អ្នកគ្រប់គ្រងគឺចាំបាច់' : 'Manager PIN is required.');
            return;
        }
        try {
            const res = await PosApi.call('complete_stale_order', {
                order_id: orderId,
                manager_pin: cleanPin,
                manager_username: this.currentUser?.username || ''
            });
            if (res && res.success) {
                alert(isKm ? `ការបញ្ជាទិញ #${orderNum} ត្រូវបានសម្គាល់ថាបានបញ្ចប់ដោយជោគជ័យ។` : `Order #${orderNum} marked complete successfully.`);
                await this.openStaleOrdersModal();
                await this.renderJobQueue();
            } else {
                alert(res?.error || res?.message || 'Failed to complete stale order.');
            }
        } catch (e) {
            alert(e.message || 'Failed to complete stale order.');
        }
    }

    // ========================================================
    // VEHICLE RECOGNITION (AUTHORITATIVE BACK OFFICE)
    // ========================================================
    static async loadVehicleProfile(plate) {
        if (!plate) return;
        const cleanPlate = (plate || '').trim().toUpperCase();
        if (!cleanPlate) return;

        try {
            const res = await PosApi.recognizeVehicle(cleanPlate);
            if (res && res.success) {
                const profile = res.profile || res;
                this.renderVehicleProfileUI(profile);
            }
        } catch (e) {
            console.warn('Error recognizing vehicle:', e);
        }
    }

    static renderVehicleProfileUI(data) {
        const profWrap = document.getElementById('cartVehicleProfile');
        if (!profWrap) return;

        const plateBadge = document.getElementById('profPlateBadge');
        const tierBadge = document.getElementById('profTierBadge');
        const custName = document.getElementById('profCustName');
        const washCount = document.getElementById('profWashCount');
        const oilText = document.getElementById('profOilText');
        const flagsList = document.getElementById('profFlagsList');

        if (plateBadge) plateBadge.textContent = data.plate_number || '-';
        if (tierBadge) {
            tierBadge.textContent = data.membership_level || data.membership_tier || 'Standard';
            tierBadge.className = `profile-tier-badge ${data.tier_class || 'regular'}`;
            if (data.membership_color) {
                tierBadge.style.backgroundColor = data.membership_color;
            }
        }
        if (custName) custName.textContent = data.customer_name || 'Walk-in Guest';
        if (washCount) washCount.textContent = `${data.wash_history_count !== undefined ? data.wash_history_count : (data.wash_count || 0)} washes`;

        if (oilText) {
            const oilDate = data.last_oil_change_date || (data.last_oil_change && data.last_oil_change.date);
            const oilKm = data.last_oil_change_mileage || (data.last_oil_change && data.last_oil_change.mileage);
            if (oilDate) {
                const km = oilKm ? ` (${Number(oilKm).toLocaleString()} km)` : '';
                oilText.textContent = `${oilDate}${km}`;
            } else {
                oilText.textContent = 'No record';
            }
        }

        if (flagsList) {
            if (Array.isArray(data.flags) && data.flags.length > 0) {
                flagsList.innerHTML = data.flags.map(f => {
                    const text = typeof f === 'object' ? (f.label || f.label_km || f.text || '') : String(f);
                    const icon = (typeof f === 'object' && f.icon) ? f.icon : 'fa-star';
                    return `<span class="profile-flag-chip"><i class="fa-solid ${icon}"></i> ${this.escapeHtml(text)}</span>`;
                }).join('');
                flagsList.style.display = 'flex';
            } else {
                flagsList.innerHTML = '';
                flagsList.style.display = 'none';
            }
        }

        // Member Panel (Requirement 1: show tier, visits this month, and what is included or used up)
        const isKm = (I18nManager.getLang() === 'km');
        const memPanel = document.getElementById('profMemberPanel');
        const memTierName = document.getElementById('memberTierName');
        const memVisitsCount = document.getElementById('memberVisitsCount');
        const benefitsChips = document.getElementById('profBenefitsChips');

        const memObj = data.membership || {};
        const tierName = data.membership_level || memObj.tier || 'Standard';
        const visitsThisMonth = data.visits_this_month !== undefined ? data.visits_this_month : (memObj.visits_this_month || 0);
        const benefits = memObj.benefits || [];
        this.currentCustomerBenefits = benefits;

        if (memPanel) {
            if (memTierName) memTierName.textContent = isKm ? (memObj.tier_name_km || tierName) : tierName;
            if (memVisitsCount) memVisitsCount.textContent = visitsThisMonth;

            if (benefitsChips) {
                if (benefits.length > 0) {
                    benefitsChips.innerHTML = benefits.map(b => {
                        const isUsed = b.is_used_up;
                        const chipClass = isUsed ? 'benefit-chip used-up' : 'benefit-chip available';
                        const chipIcon = isUsed ? 'fa-ban' : 'fa-circle-check';
                        const svcTitle = isKm ? (b.service_name_km || b.service_name) : b.service_name;
                        const statusTxt = isKm ? (b.status_text_km || b.status_text) : b.status_text;
                        return `<span class="${chipClass}"><i class="fa-solid ${chipIcon}"></i> ${this.escapeHtml(svcTitle)}: ${this.escapeHtml(statusTxt)}</span>`;
                    }).join('');
                } else {
                    benefitsChips.innerHTML = `<span class="text-muted" style="font-size: 0.72rem;">${isKm ? 'គ្មានសេវាឥតគិតថ្លៃក្នុងខែនេះទេ' : 'No complimentary services included'}</span>`;
                }
            }
            memPanel.style.display = 'block';
        }

        // Apply any eligible included services at no charge automatically (Requirement 1)
        this.applyMemberBenefitsToCart();

        // Loyalty Reward Prompt Banner (Requirement 3: when a reward is earned, show prompt)
        const rewardBanner = document.getElementById('cartLoyaltyRewardBanner');
        const rewardDesc = document.getElementById('loyaltyRewardDesc');
        const rewardBadge = document.getElementById('cartLoyaltyRewardStatusBadge');

        if (data.loyalty_reward && !this.loyaltyRewardActionChosen) {
            this.activeLoyaltyReward = data.loyalty_reward;
            if (rewardBanner) {
                if (rewardDesc) {
                    rewardDesc.textContent = isKm ? (data.loyalty_reward.prompt_text_km || data.loyalty_reward.prompt_text) : data.loyalty_reward.prompt_text;
                }
                rewardBanner.style.display = 'flex';
            }
            if (rewardBadge) rewardBadge.style.display = 'none';
        } else if (!this.loyaltyRewardActionChosen) {
            this.activeLoyaltyReward = null;
            if (rewardBanner) rewardBanner.style.display = 'none';
            if (rewardBadge) rewardBadge.style.display = 'none';
        }

        profWrap.style.display = 'block';
    }

    // ========================================================
    // MEMBER, UPSELL & LOYALTY REWARD LOGIC (Requirements 1, 2, 3)
    // ========================================================
    static applyMemberBenefitsToCart() {
        if (!this.currentCustomerBenefits || !Array.isArray(this.currentCustomerBenefits)) return;
        let modified = false;
        this.currentCustomerBenefits.forEach(benefit => {
            if (benefit.auto_free && !benefit.is_used_up && benefit.service_id) {
                const matchItem = this.cart.find(it => it.type === 'service' && Number(it.service_id || it.id) === Number(benefit.service_id));
                if (matchItem && !matchItem.is_member_benefit) {
                    matchItem.is_member_benefit = true;
                    matchItem.price_usd = 0.00;
                    matchItem.price_khr = 0;
                    matchItem.note = 'Included Member Benefit (No Charge)';
                    modified = true;
                }
            }
        });
        if (modified) {
            this.renderCart();
        }
    }

    static checkCartUpsellRules() {
        if (!this.cart || this.cart.length === 0) return;
        if (this._currentUpsellModalOpen) return;

        if (this._upsellCheckTimeout) {
            clearTimeout(this._upsellCheckTimeout);
        }
        this._upsellCheckTimeout = setTimeout(async () => {
            try {
                const plate = this.currentCustomer?.plate || '';
                const custId = this.currentCustomer?.customer_id || null;
                const res = await PosApi.evaluateCartUpsell(this.cart, custId, plate, this.selectedVehicleType);
                if (res && res.success && res.has_offer && res.offer) {
                    const offer = res.offer;
                    if (!this._dismissedUpsellIds.has(offer.id) && !this._currentUpsellModalOpen) {
                        this.showUpsellOfferModal(offer);
                    }
                }
            } catch (e) {
                console.warn('Upsell rule evaluation notice:', e);
            }
        }, 400);
    }

    static showUpsellOfferModal(offer) {
        const modal = document.getElementById('modalUpsellPrompt');
        if (!modal) return;
        this.activeUpsellOffer = offer;
        this._currentUpsellModalOpen = true;

        const isKm = (I18nManager.getLang() === 'km');
        const isAddon = (offer.action_type === 'add_service');

        const tagEl = document.getElementById('upsellModalTag');
        const msgEl = document.getElementById('upsellModalMessage');
        const subtextEl = document.getElementById('upsellModalSubtext');
        const targetNameEl = document.getElementById('upsellTargetName');
        const actionBadgeEl = document.getElementById('upsellActionBadge');
        const priceUsdEl = document.getElementById('upsellPromoPriceUsd');
        const priceKhrEl = document.getElementById('upsellPromoPriceKhr');
        const hintEl = document.getElementById('upsellFlowHintText');
        const acceptTextEl = document.getElementById('upsellAcceptBtnText');

        if (tagEl) {
            tagEl.textContent = isKm ? (isAddon ? '✨ ការផ្តល់ជូនបន្ថែមពិសេស' : '✨ កញ្ចប់ដំឡើងពិសេស') : (isAddon ? 'Special Add-On Offer' : 'Special Upgrade Offer');
        }
        if (msgEl) {
            msgEl.textContent = isKm ? (offer.message_km || offer.message || offer.title_km) : (offer.message || offer.title);
        }
        if (targetNameEl) {
            targetNameEl.textContent = isKm ? (offer.target_name_km || offer.target_name) : (offer.target_name || offer.target_name_km);
        }
        if (actionBadgeEl) {
            actionBadgeEl.textContent = isAddon ? (isKm ? '+ បន្ថែមសេវា' : '+ ADD-ON') : (isKm ? '⟳ ដំឡើងកញ្ចប់' : '⟳ UPGRADE');
            actionBadgeEl.style.background = isAddon ? '#ecfdf5' : '#f5f3ff';
            actionBadgeEl.style.color = isAddon ? '#059669' : '#7c3aed';
            actionBadgeEl.style.borderColor = isAddon ? '#a7f3d0' : '#ddd6fe';
        }
        if (subtextEl) {
            const desc = isKm ? (offer.description_km || offer.description) : (offer.description || offer.description_km);
            subtextEl.textContent = desc || (isKm ? 'ការផ្តល់ជូនពិសេសពីហាង' : 'Special promotional offer.');
        }

        const priceUsd = Number(offer.offer_price_usd !== undefined ? offer.offer_price_usd : 5.00);
        const rateKhr = 4100;
        const priceKhr = offer.offer_price_khr || Math.round(priceUsd * rateKhr);
        if (priceUsdEl) {
            priceUsdEl.textContent = (isAddon ? '+$' : '$') + priceUsd.toFixed(2);
        }
        if (priceKhrEl) {
            priceKhrEl.textContent = `(${priceKhr.toLocaleString()} ៛)`;
        }
        if (hintEl) {
            if (isAddon) {
                hintEl.textContent = isKm ? 'លាងរថយន្តខាងក្រៅមុន រួចបាញ់ក្រមួន Wax & ប៉ូលា។ សេវាទាំងពីរស្ថិតក្នុងកន្ត្រកតែមួយ។' : 'Wash exterior first, then crew applies wax & polish. Both items stay in order.';
            } else {
                hintEl.textContent = isKm ? 'ដំឡើងសេវាក្នុងកន្ត្រកទៅកញ្ចប់ពេញលេញក្នុងតម្លៃពិសេស។' : 'Replaces the basic item in your cart with this full premium package.';
            }
        }
        if (acceptTextEl) {
            acceptTextEl.textContent = isKm ? (isAddon ? `យល់ព្រមបន្ថែម (+$${priceUsd.toFixed(2)})` : `យល់ព្រមដំឡើង ($${priceUsd.toFixed(2)})`) : (isAddon ? `Add to Cart (+$${priceUsd.toFixed(2)})` : `Upgrade ($${priceUsd.toFixed(2)})`);
        }

        modal.classList.add('open');
    }

    static handleDeclineUpsell() {
        if (this.activeUpsellOffer) {
            this._dismissedUpsellIds.add(this.activeUpsellOffer.id);
        }
        this._currentUpsellModalOpen = false;
        document.getElementById('modalUpsellPrompt')?.classList.remove('open');
    }

    static handleAcceptUpsell() {
        if (!this.activeUpsellOffer) return;
        const offer = this.activeUpsellOffer;
        this._dismissedUpsellIds.add(offer.id);
        this._currentUpsellModalOpen = false;
        document.getElementById('modalUpsellPrompt')?.classList.remove('open');

        const catalog = PosStorage.getCatalog();
        const services = catalog?.services || [];

        if (offer.action_type === 'upgrade_service') {
            const replaceIdx = this.cart.findIndex(it => it.type === 'service' && Number(it.service_id || it.id) === Number(offer.replace_service_id));
            const targetSvc = services.find(s => Number(s.id) === Number(offer.target_service_id)) || {
                id: offer.target_service_id,
                name_en: offer.target_name,
                name_km: offer.target_name_km || offer.target_name
            };
            const upgradedItem = {
                id: targetSvc.id,
                service_id: targetSvc.id,
                product_id: null,
                type: 'service',
                name_en: targetSvc.name_en,
                name_km: targetSvc.name_km || targetSvc.name_en,
                price_usd: Number(offer.offer_price_usd || 5.00),
                price_khr: Number(offer.offer_price_khr || 20500),
                qty: 1,
                is_upsell: true,
                offer_price_usd: Number(offer.offer_price_usd || 5.00),
                note: 'Upgraded Offer'
            };
            if (replaceIdx !== -1) {
                this.cart.splice(replaceIdx, 1, upgradedItem);
            } else {
                this.cart.push(upgradedItem);
            }
        } else if (offer.action_type === 'add_service') {
            const targetSvc = services.find(s => Number(s.id) === Number(offer.target_service_id)) || {
                id: offer.target_service_id,
                name_en: offer.target_name,
                name_km: offer.target_name_km || offer.target_name
            };
            this.cart.push({
                id: targetSvc.id,
                service_id: targetSvc.id,
                product_id: null,
                type: 'service',
                name_en: targetSvc.name_en,
                name_km: targetSvc.name_km || targetSvc.name_en,
                price_usd: Number(offer.offer_price_usd || 5.00),
                price_khr: Number(offer.offer_price_khr || 20500),
                qty: 1,
                is_upsell: true,
                offer_price_usd: Number(offer.offer_price_usd || 5.00),
                note: 'Upsell Offer'
            });
        }

        this.renderCart();
        this.showToastNotice(I18nManager.t('upgradeOffer') || 'Offer accepted!', 'success');
    }

    static handleGiveLoyaltyReward() {
        this.loyaltyRewardGiven = true;
        this.loyaltyRewardActionChosen = true;
        const banner = document.getElementById('cartLoyaltyRewardBanner');
        if (banner) banner.style.display = 'none';
        const badge = document.getElementById('cartLoyaltyRewardStatusBadge');
        if (badge) {
            badge.innerHTML = `<i class="fa-solid fa-gift"></i> ${I18nManager.t('rewardGivenBadge') || 'Reward: Free air freshener (Given)'}`;
            badge.style.display = 'flex';
        }
        this.showToastNotice('Loyalty reward recorded as Given', 'success');
    }

    static handleSkipLoyaltyReward() {
        this.loyaltyRewardGiven = false;
        this.loyaltyRewardActionChosen = true;
        const banner = document.getElementById('cartLoyaltyRewardBanner');
        if (banner) banner.style.display = 'none';
        const badge = document.getElementById('cartLoyaltyRewardStatusBadge');
        if (badge) {
            badge.innerHTML = `<i class="fa-solid fa-xmark"></i> ${I18nManager.t('rewardSkippedBadge') || 'Reward: Skipped'}`;
            badge.style.display = 'flex';
        }
    }

    // ========================================================
    // APPOINTMENTS SCHEDULER (AUTHORITATIVE BACK OFFICE)
    // ========================================================
    static currentApptFilter = 'all';
    static cachedAppointments = [];

    static setApptFilterTab(filter) {
        this.currentApptFilter = filter || 'all';
        const tabs = document.querySelectorAll('.btn-appt-tab');
        tabs.forEach(tab => {
            if (tab.getAttribute('data-filter') === this.currentApptFilter) {
                tab.classList.add('active');
            } else {
                tab.classList.remove('active');
            }
        });
        this.renderFilteredAppointments();
    }

    static async setApptDateQuick(which) {
        const today = new Date();
        let targetDate = new Date();
        if (which === 'tomorrow') {
            targetDate.setDate(today.getDate() + 1);
        }
        const yyyy = targetDate.getFullYear();
        const mm = String(targetDate.getMonth() + 1).padStart(2, '0');
        const dd = String(targetDate.getDate()).padStart(2, '0');
        const dateStr = `${yyyy}-${mm}-${dd}`;

        const viewDateInput = document.getElementById('apptViewDate');
        const bookDateInput = document.getElementById('apptBookingDate');
        if (viewDateInput) viewDateInput.value = dateStr;
        if (bookDateInput) bookDateInput.value = dateStr;

        const btnToday = document.getElementById('btnApptQuickToday');
        const btnTomorrow = document.getElementById('btnApptQuickTomorrow');
        if (which === 'today') {
            btnToday?.classList.add('active');
            btnTomorrow?.classList.remove('active');
        } else {
            btnTomorrow?.classList.add('active');
            btnToday?.classList.remove('active');
        }

        await this.loadAppointmentSlots();
        await this.loadAppointmentsList();
    }

    static async renderAppointmentsScreen() {
        const todayStr = new Date().toISOString().split('T')[0];
        const dateInput = document.getElementById('apptBookingDate');
        const viewDateInput = document.getElementById('apptViewDate');

        if (dateInput && !dateInput.value) {
            dateInput.value = todayStr;
            dateInput.min = todayStr;
        }
        if (viewDateInput && !viewDateInput.value) {
            viewDateInput.value = todayStr;
        }

        // Populate services dropdown if empty
        const svcSelect = document.getElementById('apptServiceSelect');
        if (svcSelect && svcSelect.options.length <= 1) {
            const catalog = PosStorage.getCatalog();
            const services = catalog?.services || [];
            svcSelect.innerHTML = '';
            services.forEach(s => {
                const opt = document.createElement('option');
                opt.value = s.id;
                const nameEn = s.name_en || s.name || '';
                const nameKm = s.name_km || nameEn;
                const priceFormatted = s.price_usd ? ` ($${parseFloat(s.price_usd).toFixed(2)})` : '';
                opt.textContent = `${nameEn} / ${nameKm}${priceFormatted}`;
                svcSelect.appendChild(opt);
            });
        }

        await this.loadAppointmentSlots();
        await this.loadAppointmentsList();
    }

    static async loadAppointmentSlots() {
        const grid = document.getElementById('apptTimeSlotsGrid');
        const indicator = document.getElementById('selectedSlotIndicator');
        const kpiSlotsEl = document.getElementById('kpiApptSlots');
        if (!grid) return;
        const dateInput = document.getElementById('apptBookingDate');
        const svcSelect = document.getElementById('apptServiceSelect');
        const date = dateInput?.value || new Date().toISOString().split('T')[0];
        const serviceId = svcSelect?.value || null;

        grid.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 1rem;"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Loading free slots...</div>`;

        try {
            const res = await PosApi.getAppointmentSlots(date, serviceId);
            if (!res || !res.success || !res.slots || res.slots.length === 0) {
                grid.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 1rem; font-weight: 600;">No slots available for this date.</div>`;
                this.selectedApptSlot = null;
                if (indicator) indicator.textContent = I18nManager.t('noSlotSelected') || 'Select a slot below';
                if (kpiSlotsEl) kpiSlotsEl.textContent = '0';
                return;
            }

            const availSlots = res.slots.filter(slot => (slot.is_free !== false && (slot.available_capacity === undefined || slot.available_capacity > 0) && (slot.available === undefined || slot.available)));
            if (kpiSlotsEl) kpiSlotsEl.textContent = availSlots.length;

            grid.innerHTML = '';
            res.slots.forEach(slot => {
                const timeVal = slot.time || slot.time_slot || slot.label;
                const isAvail = (slot.is_free !== false && (slot.available_capacity === undefined || slot.available_capacity > 0) && (slot.available === undefined || slot.available));
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'time-slot-btn';
                btn.textContent = slot.label || timeVal;
                btn.setAttribute('data-time', timeVal);
                if (!isAvail) {
                    btn.classList.add('disabled');
                    btn.disabled = true;
                    btn.title = 'Slot full or unavailable';
                } else {
                    if (this.selectedApptSlot === timeVal) {
                        btn.classList.add('active');
                        if (indicator) {
                            indicator.innerHTML = `<i class="fa-solid fa-circle-check mr-1"></i> ${I18nManager.t('selectedSlot') || 'Selected:'} ${timeVal}`;
                        }
                    }
                    btn.addEventListener('click', () => {
                        grid.querySelectorAll('.time-slot-btn').forEach(b => b.classList.remove('active'));
                        btn.classList.add('active');
                        this.selectedApptSlot = timeVal;
                        const hiddenInput = document.getElementById('selectedTimeSlot');
                        if (hiddenInput) hiddenInput.value = timeVal;
                        if (indicator) {
                            indicator.innerHTML = `<i class="fa-solid fa-circle-check mr-1"></i> ${I18nManager.t('selectedSlot') || 'Selected:'} ${timeVal}`;
                        }
                    });
                }
                grid.appendChild(btn);
            });
        } catch (e) {
            console.warn('Error loading appointment slots:', e);
            grid.innerHTML = `<div style="grid-column: 1/-1; color: var(--danger); padding: 1rem; text-align: center;">Failed to load slots.</div>`;
            if (kpiSlotsEl) kpiSlotsEl.textContent = '0';
        }
    }

    static async handleSaveAppointment(e) {
        if (e) e.preventDefault();
        const dateInput = document.getElementById('apptBookingDate');
        const svcSelect = document.getElementById('apptServiceSelect');
        const plateInput = document.getElementById('apptPlateInput');
        const nameInput = document.getElementById('apptCustomerName');
        const phoneInput = document.getElementById('apptCustomerPhone');
        const notesInput = document.getElementById('apptNotes');
        const btnSave = document.getElementById('btnSaveAppt');
        const indicator = document.getElementById('selectedSlotIndicator');

        const date = dateInput?.value;
        const timeSlot = this.selectedApptSlot;
        const serviceId = svcSelect?.value;
        const plate = (plateInput?.value || '').trim().toUpperCase();
        const customerName = (nameInput?.value || '').trim();
        const customerPhone = (phoneInput?.value || '').trim();
        const notes = (notesInput?.value || '').trim();

        if (!date) {
            this.showToastNotice('Please select an appointment date.', 'warning');
            return;
        }
        if (!timeSlot) {
            this.showToastNotice('Please select a free time slot.', 'warning');
            return;
        }
        if (!serviceId) {
            this.showToastNotice('Please choose a service.', 'warning');
            return;
        }
        if (!plate) {
            this.showToastNotice('Please enter the vehicle plate number.', 'warning');
            return;
        }

        if (btnSave) btnSave.disabled = true;

        try {
            const payload = {
                plate_number: plate,
                vehicle_plate: plate,
                service_id: parseInt(serviceId),
                appointment_date: date,
                date: date,
                appointment_time: timeSlot,
                time_slot: timeSlot,
                customer_name: customerName,
                customer_phone: customerPhone,
                notes: notes,
                staff_id: this.currentUser?.id || null
            };

            const res = await PosApi.createAppointment(payload);
            if (res && res.success) {
                this.showToastNotice('Appointment booked successfully!', 'success');
                this.playChimeSound();
                // Clear inputs
                if (plateInput) plateInput.value = '';
                if (nameInput) nameInput.value = '';
                if (phoneInput) phoneInput.value = '';
                if (notesInput) notesInput.value = '';
                this.selectedApptSlot = null;
                const hiddenInput = document.getElementById('selectedTimeSlot');
                if (hiddenInput) hiddenInput.value = '';
                if (indicator) indicator.textContent = I18nManager.t('noSlotSelected') || 'Select a slot below';

                // Refresh slots and appointments list
                await this.loadAppointmentSlots();
                const viewDateInput = document.getElementById('apptViewDate');
                if (viewDateInput) {
                    viewDateInput.value = date;
                }
                await this.loadAppointmentsList();
            } else {
                this.showToastNotice(res?.error || 'Failed to book appointment.', 'danger');
            }
        } catch (err) {
            console.error('Save appointment error:', err);
            this.showToastNotice('Error connecting to back office.', 'danger');
        } finally {
            if (btnSave) btnSave.disabled = false;
        }
    }

    static async loadAppointmentsList() {
        const listContainer = document.getElementById('appointmentsList');
        const viewDateInput = document.getElementById('apptViewDate');
        const date = viewDateInput?.value || new Date().toISOString().split('T')[0];

        if (!listContainer) return;
        listContainer.innerHTML = `<div style="text-align: center; color: var(--text-muted); padding: 2.5rem;"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Loading appointments...</div>`;

        try {
            const res = await PosApi.getAppointments(date);
            const appointments = (res && res.success && Array.isArray(res.appointments)) ? res.appointments : [];
            this.cachedAppointments = appointments;

            // Compute KPI counts
            const totalCount = appointments.length;
            const pendingCount = appointments.filter(a => a.status === 'pending' || a.status === 'booked' || a.status === 'confirmed').length;
            const arrivedCount = appointments.filter(a => a.status === 'arrived' || a.status === 'in_progress' || a.status === 'completed').length;

            // Update KPI metric elements
            const kpiTotalEl = document.getElementById('kpiApptTotal');
            const kpiPendingEl = document.getElementById('kpiApptPending');
            const kpiArrivedEl = document.getElementById('kpiApptArrived');
            if (kpiTotalEl) kpiTotalEl.textContent = totalCount;
            if (kpiPendingEl) kpiPendingEl.textContent = pendingCount;
            if (kpiArrivedEl) kpiArrivedEl.textContent = arrivedCount;

            // Update header and tab count badges
            const apptCountBadge = document.getElementById('apptCountBadge');
            const tabCountAll = document.getElementById('tabCountApptAll');
            const tabCountPending = document.getElementById('tabCountApptPending');
            const tabCountArrived = document.getElementById('tabCountApptArrived');

            if (apptCountBadge) apptCountBadge.textContent = totalCount;
            if (tabCountAll) tabCountAll.textContent = totalCount;
            if (tabCountPending) tabCountPending.textContent = pendingCount;
            if (tabCountArrived) tabCountArrived.textContent = arrivedCount;

            // Render according to active tab filter
            this.renderFilteredAppointments();
        } catch (e) {
            console.warn('Error loading appointments:', e);
            listContainer.innerHTML = `<div style="text-align: center; color: var(--danger); padding: 2rem;">Failed to load appointments.</div>`;
        }
    }

    static currentApptSearch = '';

    static handleApptSearchFilter(val) {
        this.currentApptSearch = (val || '').trim().toLowerCase();
        const clearBtn = document.getElementById('btnClearApptSearch');
        if (clearBtn) {
            clearBtn.style.display = this.currentApptSearch ? 'inline-flex' : 'none';
        }
        this.renderFilteredAppointments();
    }

    static clearApptSearchFilter() {
        this.currentApptSearch = '';
        const searchInput = document.getElementById('apptSearchFilterInput');
        if (searchInput) searchInput.value = '';
        const clearBtn = document.getElementById('btnClearApptSearch');
        if (clearBtn) clearBtn.style.display = 'none';
        this.renderFilteredAppointments();
    }

    static renderFilteredAppointments() {
        const listContainer = document.getElementById('appointmentsList');
        if (!listContainer) return;

        const appointments = this.cachedAppointments || [];
        const filter = this.currentApptFilter || 'all';
        const search = (this.currentApptSearch || '').trim().toLowerCase();

        let filtered = appointments;
        if (filter === 'pending') {
            filtered = appointments.filter(a => a.status !== 'arrived' && a.status !== 'in_progress' && a.status !== 'completed');
        } else if (filter === 'arrived') {
            filtered = appointments.filter(a => a.status === 'arrived' || a.status === 'in_progress' || a.status === 'completed');
        }

        if (search) {
            filtered = filtered.filter(a => {
                const plate = (a.plate_number || a.vehicle_plate || '').toLowerCase();
                const name = (a.customer_name || '').toLowerCase();
                const phone = (a.customer_phone || '').toLowerCase();
                const notes = (a.notes || '').toLowerCase();
                const svc = (a.service_name_km || a.service_name_en || a.service_name || '').toLowerCase();
                return plate.includes(search) || name.includes(search) || phone.includes(search) || notes.includes(search) || svc.includes(search);
            });
        }

        if (filtered.length === 0) {
            let emptyMsg = I18nManager.t('noApptsFound') || 'No appointments found for this date.';
            if (search) {
                emptyMsg = `No appointments matching "${this.escapeHtml(search)}"`;
            } else if (filter === 'pending') {
                emptyMsg = I18nManager.t('noPendingAppts') || 'No pending appointments found.';
            } else if (filter === 'arrived') {
                emptyMsg = I18nManager.t('noArrivedAppts') || 'No arrived appointments yet.';
            }

            listContainer.innerHTML = `
                <div class="appt-empty-state">
                    <div class="appt-empty-icon-wrap"><i class="fa-regular fa-calendar-xmark"></i></div>
                    <p class="appt-empty-title">${emptyMsg}</p>
                    ${search ? `<button type="button" class="btn btn-sm btn-outline mt-2" onclick="PosApp.clearApptSearchFilter()"><i class="fa-solid fa-xmark mr-1"></i> Clear Search</button>` : ''}
                </div>
            `;
            return;
        }

        const isKm = I18nManager.getLang() === 'km';
        const viewQueueLabel = I18nManager.t('viewInQueue') || 'View in Queue';
        let html = '';
        filtered.forEach(appt => {
            const isArrived = (appt.status === 'arrived' || appt.status === 'in_progress' || appt.status === 'completed');
            const timeStr = appt.appointment_time ? appt.appointment_time.slice(0, 5) : (appt.time_slot || '--:--');
            const plateText = appt.plate_number || appt.vehicle_plate || 'N/A';
            const svcName = isKm ? (appt.service_name_km || appt.service_name_en || appt.service_name || 'Car Wash') : (appt.service_name_en || appt.service_name || 'Car Wash');
            const custName = appt.customer_name || (I18nManager.t('walkInGuest') || 'Guest');
            const custPhone = appt.customer_phone || '';
            const statusLabel = isArrived ? (I18nManager.t('kpiArrived') || 'Arrived') : (I18nManager.t('kpiPendingArrival') || 'Pending');

            html += `
                <div class="appt-card-row ${isArrived ? 'is-arrived' : 'is-pending'}">
                    <div class="appt-card-left">
                        <div class="appt-time-box ${isArrived ? 'time-arrived' : 'time-pending'}">
                            <i class="fa-regular fa-clock"></i>
                            <span>${timeStr}</span>
                        </div>
                        <div class="appt-plate-badge-dark">
                            <i class="fa-solid fa-car"></i>
                            <span>${this.escapeHtml(plateText)}</span>
                        </div>
                    </div>
                    <div class="appt-card-mid">
                        <div class="appt-customer-row">
                            <span class="appt-customer-name">
                                <i class="fa-solid fa-user"></i>
                                ${this.escapeHtml(custName)}
                            </span>
                            ${custPhone ? `
                                <span class="appt-customer-phone">
                                    <i class="fa-solid fa-phone"></i>
                                    ${this.escapeHtml(custPhone)}
                                </span>
                            ` : ''}
                        </div>
                        <div class="appt-service-row">
                            <span class="appt-service-pill">
                                <i class="fa-solid fa-spray-can-sparkles"></i>
                                ${this.escapeHtml(svcName)}
                            </span>
                            ${appt.notes ? `
                                <span class="appt-note-pill" title="${this.escapeHtml(appt.notes)}">
                                    <i class="fa-solid fa-note-sticky"></i>
                                    ${this.escapeHtml(appt.notes)}
                                </span>
                            ` : ''}
                        </div>
                    </div>
                    <div class="appt-card-actions">
                        ${!isArrived ? `
                            <button type="button" class="btn-appt-arrived" onclick="PosApp.handleAppointmentArrived(${appt.id})">
                                <i class="fa-solid fa-flag-checkered"></i>
                                <span>${I18nManager.t('btnCustomerArrived') || 'Customer Arrived'}</span>
                            </button>
                        ` : `
                            <div class="appt-arrived-group">
                                <span class="appt-status-arrived-pill">
                                    <i class="fa-solid fa-circle-check"></i>
                                    <span>${statusLabel}</span>
                                </span>
                                <button type="button" class="btn-appt-view-queue" onclick="PosApp.switchView('queue')" title="${viewQueueLabel}">
                                    <i class="fa-solid fa-warehouse"></i>
                                    <span>${viewQueueLabel}</span>
                                </button>
                            </div>
                        `}
                    </div>
                </div>
            `;
        });

        listContainer.innerHTML = html;
    }

    static async handleAppointmentArrived(apptId) {
        if (!apptId) return;
        try {
            const staffId = this.currentUser?.id || 1;
            const res = await PosApi.appointmentArrived(apptId, staffId);
            if (res && res.success) {
                if (res.requires_payment && res.appointment) {
                    this.currentAppointmentId = res.appointment.id;
                    this.currentCustomer = {
                        customer_id: null,
                        vehicle_id: null,
                        name: res.appointment.customer_name || 'Walk-in Guest',
                        phone: res.appointment.customer_phone || '',
                        plate: res.appointment.plate_number,
                        vehicle_type: res.appointment.vehicle_type || 'small_car'
                    };
                    this.selectedVehicleType = res.appointment.vehicle_type || 'small_car';
                    this.updateVehicleTypeUI(this.selectedVehicleType);
                    const pInput = document.getElementById('searchCustomerInput');
                    if (pInput) pInput.value = res.appointment.plate_number;

                    const priceUsd = parseFloat(res.appointment.service_price) || 3.50;
                    const rate = this.exchangeRate || 4100;
                    this.cart = [{
                        type: 'service',
                        service_id: res.appointment.service_id,
                        product_id: null,
                        name_en: res.appointment.service_name || 'Car Wash',
                        name_km: res.appointment.service_name || 'Car Wash',
                        price_usd: priceUsd,
                        price_khr: Math.round(priceUsd * rate),
                        qty: 1
                    }];
                    this.renderCart();
                    this.switchView('pos');
                    this.showToastNotice(`Appointment for ${res.appointment.plate_number} loaded into cart. Please collect payment to admit vehicle.`, 'info');
                    this.playChimeSound();
                } else {
                    this.showToastNotice('Customer marked as arrived! Queue updated.', 'success');
                    this.playChimeSound();
                    await this.loadAppointmentsList();
                    await this.fetchBaysAndQueue(true);
                }
            } else {
                this.showToastNotice(res?.error || 'Failed to mark appointment arrived.', 'danger');
            }
        } catch (e) {
            console.error('Error in handleAppointmentArrived:', e);
            this.showToastNotice('Failed to connect to back office.', 'danger');
        }
    }

    static async pollShopFloorData() {
        if (!this.currentUser) return;
        try {
            // Poll notifications
            await this.pollNotifications();

            const role = (this.currentUser.role || '').toLowerCase();
            if (role === 'washer') {
                await this.renderWasherScreen();
            } else if (role === 'technical' || role === 'mechanic') {
                await this.renderMechanicScreen();
            } else {
                await this.fetchBaysAndQueue(true);
                if (document.getElementById('queueGrid')) {
                    await this.renderJobQueue(true);
                }
            }

            // Refresh wait times from back office
            await this.fetchWaitTimes();

            // Refresh appointment modal if currently open
            const modalAppt = document.getElementById('modalAppointment');
            if (modalAppt && modalAppt.classList.contains('open')) {
                await this.refreshAppointmentModal();
            }

            this.lastSyncSuccessTime = Date.now();
            this.isOnline = true;
            this.updateOfflineManualBanner();
        } catch (e) {
            console.warn('Shop floor poll error:', e);
            const elapsed = Date.now() - (this.lastSyncSuccessTime || Date.now());
            if (elapsed > 60000 || !navigator.onLine) {
                this.isOnline = false;
                this.updateOfflineManualBanner();
            }
        }
    }

    // ========================================================
    // CASHIER ACTIONS DASHBOARD & CONTROLS
    // ========================================================

    static initCashierActionsListeners() {
        // Open Cashier Actions Modal
        document.getElementById('btnOpenCashierActions')?.addEventListener('click', () => {
            this.showCashierActionsModal();
        });

        // Close Cashier Actions Modal
        const closeCashierActions = () => {
            document.getElementById('modalCashierActions')?.classList.remove('open');
        };
        document.getElementById('btnCloseCashierActions')?.addEventListener('click', closeCashierActions);
        document.getElementById('btnDismissCashierActions')?.addEventListener('click', closeCashierActions);

        // 10 Action Buttons
        document.getElementById('btnActionCashIn')?.addEventListener('click', () => {
            closeCashierActions();
            this.showCashMovementModal('cash_in');
        });
        document.getElementById('btnActionCashOut')?.addEventListener('click', () => {
            closeCashierActions();
            this.showCashMovementModal('cash_out');
        });
        document.getElementById('btnActionOpenDrawer')?.addEventListener('click', () => {
            closeCashierActions();
            this.showOpenDrawerModal();
        });
        document.getElementById('btnActionVoidReceipt')?.addEventListener('click', () => {
            closeCashierActions();
            this.showVoidReceiptModal();
        });
        document.getElementById('btnActionReprintReceipt')?.addEventListener('click', () => {
            closeCashierActions();
            this.showReprintReceiptModal();
        });
        document.getElementById('btnActionEditFloat')?.addEventListener('click', () => {
            closeCashierActions();
            this.showEditOpeningFloatModal();
        });
        document.getElementById('btnActionLockScreen')?.addEventListener('click', () => {
            closeCashierActions();
            this.handleActionLockScreen();
        });
        document.getElementById('btnActionSwitchUser')?.addEventListener('click', () => {
            closeCashierActions();
            this.handleActionSwitchUser();
        });
        document.getElementById('btnActionEndShift')?.addEventListener('click', () => {
            closeCashierActions();
            this.handleActionEndShift();
        });
        document.getElementById('btnActionEndDay')?.addEventListener('click', () => {
            closeCashierActions();
            this.handleActionEndDay();
        });

        // Cash Movement Sub-Modal
        const closeCashMovement = () => {
            document.getElementById('modalCashMovement')?.classList.remove('open');
        };
        document.getElementById('btnCloseCashMovementModal')?.addEventListener('click', closeCashMovement);
        document.getElementById('btnCancelCashMovement')?.addEventListener('click', closeCashMovement);
        document.getElementById('btnSubmitCashMovement')?.addEventListener('click', () => this.handleCashMovementSubmit());

        // Quick Preset Chips for Cash Movement
        document.querySelectorAll('.cash-preset-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                const addUsd = parseFloat(chip.dataset.usd || 0);
                const addKhr = parseInt(chip.dataset.khr || 0);
                const usdInp = document.getElementById('cashMovementUsdInput');
                const khrInp = document.getElementById('cashMovementKhrInput');
                if (addUsd > 0 && usdInp) {
                    const cur = parseFloat(usdInp.value || 0);
                    usdInp.value = (cur + addUsd).toFixed(2);
                }
                if (addKhr > 0 && khrInp) {
                    const cur = parseInt(khrInp.value || 0);
                    khrInp.value = cur + addKhr;
                }
                this.checkCashOutManagerAuthRequired();
            });
        });

        document.getElementById('cashMovementUsdInput')?.addEventListener('input', () => this.checkCashOutManagerAuthRequired());
        document.getElementById('cashMovementKhrInput')?.addEventListener('input', () => this.checkCashOutManagerAuthRequired());

        // Open Drawer Sub-Modal
        const closeOpenDrawer = () => {
            document.getElementById('modalOpenDrawerPrompt')?.classList.remove('open');
        };
        document.getElementById('btnCloseOpenDrawerModal')?.addEventListener('click', closeOpenDrawer);
        document.getElementById('btnCancelOpenDrawer')?.addEventListener('click', closeOpenDrawer);
        document.getElementById('btnSubmitOpenDrawer')?.addEventListener('click', () => this.handleOpenDrawerSubmit());

        // Void Receipt Sub-Modal
        const closeVoidModal = () => {
            document.getElementById('modalVoidPrompt')?.classList.remove('open');
        };
        document.getElementById('btnCloseVoidModal')?.addEventListener('click', closeVoidModal);
        document.getElementById('btnCancelVoidModal')?.addEventListener('click', closeVoidModal);
        document.getElementById('btnSubmitVoid')?.addEventListener('click', () => this.handleVoidSubmit());
        document.getElementById('voidOrderSearchInput')?.addEventListener('input', (e) => this.filterVoidOrdersList(e.target.value));

        // Reprint Receipt Sub-Modal
        const closeReprintModal = () => {
            document.getElementById('modalReprintPrompt')?.classList.remove('open');
        };
        document.getElementById('btnCloseReprintModal')?.addEventListener('click', closeReprintModal);
        document.getElementById('btnDismissReprintModal')?.addEventListener('click', closeReprintModal);
        document.getElementById('reprintOrderSearchInput')?.addEventListener('input', (e) => this.filterReprintOrdersList(e.target.value));

        // Edit Opening Float Sub-Modal
        const closeEditFloat = () => {
            document.getElementById('modalEditOpeningFloat')?.classList.remove('open');
        };
        document.getElementById('btnCloseEditFloatModal')?.addEventListener('click', closeEditFloat);
        document.getElementById('btnCancelEditFloat')?.addEventListener('click', closeEditFloat);
        document.getElementById('btnSubmitEditFloat')?.addEventListener('click', () => this.handleEditOpeningFloatSubmit());
    }

    static checkCashierActionAllowed() {
        if (this.shiftBadgeState === 'day_closed') {
            this.showAppAlert('Business day is closed. No cashier actions are permitted.', 'warning', 'Day Closed');
            return false;
        }
        const shift = this.activeShift || PosStorage.getCurrentShift();
        if (!shift || !shift.id || this.shiftBadgeState === 'no_shift') {
            this.showAppAlert('No active shift is open. Please open your shift first before performing cashier actions.', 'warning', 'Shift Required');
            return false;
        }
        return true;
    }

    static showCashierActionsModal() {
        const shift = this.activeShift || PosStorage.getCurrentShift();
        const statusEl = document.getElementById('cashierActionsShiftStatus');
        if (statusEl) {
            if (this.shiftBadgeState === 'day_closed') {
                statusEl.innerHTML = '<span style="color: #dc2626; font-weight: 700;"><i class="fa-solid fa-lock"></i> Day Closed (Sales Locked)</span>';
            } else if (shift && shift.id && this.shiftBadgeState !== 'no_shift') {
                const shiftId = shift.id || shift.shift_id;
                const cashierName = this.currentUser?.full_name || 'Cashier';
                statusEl.innerHTML = `<span style="color: #059669; font-weight: 700;"><i class="fa-solid fa-circle-check"></i> Shift #${shiftId} Active</span> • Cashier: ${cashierName}`;
            } else {
                statusEl.innerHTML = '<span style="color: #dc2626; font-weight: 700;"><i class="fa-solid fa-triangle-exclamation"></i> No Active Shift (Open Shift First)</span>';
            }
        }
        document.getElementById('modalCashierActions')?.classList.add('open');
    }

    // 1 & 2. Cash In & Cash Out
    static showCashMovementModal(type = 'cash_in') {
        if (!this.checkCashierActionAllowed()) return;
        this.currentCashMovementType = type;

        const header = document.getElementById('cashMovementHeader');
        const icon = document.getElementById('cashMovementHeaderIcon');
        const title = document.getElementById('cashMovementTitle');
        const subtitle = document.getElementById('cashMovementSubtitle');
        const btnText = document.getElementById('cashMovementSubmitBtnText');
        const btnSubmit = document.getElementById('btnSubmitCashMovement');

        document.getElementById('cashMovementUsdInput').value = '';
        document.getElementById('cashMovementKhrInput').value = '';
        document.getElementById('cashMovementReasonInput').value = '';
        document.getElementById('cashMovementMgrUser').value = '';
        document.getElementById('cashMovementMgrPin').value = '';
        document.getElementById('cashMovementMgrAuthBox').style.display = 'none';

        if (type === 'cash_in') {
            if (header) { header.style.background = '#f0fdf4'; header.style.borderColor = '#bbf7d0'; }
            if (icon) { icon.style.background = '#dcfce7'; icon.style.color = '#16a34a'; icon.innerHTML = '<i class="fa-solid fa-arrow-down-to-bracket"></i>'; }
            if (title) { title.textContent = 'Cash In (បង់ប្រាក់ចូលថត)'; title.style.color = '#15803d'; }
            if (subtitle) { subtitle.textContent = 'Record cash added to register drawer'; subtitle.style.color = '#166534'; }
            if (btnText) btnText.textContent = 'Confirm Cash In';
            if (btnSubmit) { btnSubmit.style.background = '#16a34a'; btnSubmit.style.borderColor = '#16a34a'; }
        } else {
            if (header) { header.style.background = '#fffbeb'; header.style.borderColor = '#fde68a'; }
            if (icon) { icon.style.background = '#fef3c7'; icon.style.color = '#d97706'; icon.innerHTML = '<i class="fa-solid fa-arrow-up-from-bracket"></i>'; }
            if (title) { title.textContent = 'Cash Out / Expense (ដកប្រាក់ចំណាយ)'; title.style.color = '#b45309'; }
            if (subtitle) { subtitle.textContent = 'Record store expense or cash payout from drawer'; subtitle.style.color = '#92400e'; }
            if (btnText) btnText.textContent = 'Confirm Cash Out';
            if (btnSubmit) { btnSubmit.style.background = '#d97706'; btnSubmit.style.borderColor = '#d97706'; }
        }

        document.getElementById('modalCashMovement')?.classList.add('open');
    }

    static checkCashOutManagerAuthRequired() {
        if (this.currentCashMovementType !== 'cash_out') {
            const box = document.getElementById('cashMovementMgrAuthBox');
            if (box) box.style.display = 'none';
            return;
        }
        const usd = parseFloat(document.getElementById('cashMovementUsdInput')?.value || 0);
        const khr = parseInt(document.getElementById('cashMovementKhrInput')?.value || 0);
        const shift = this.activeShift || PosStorage.getCurrentShift();
        const rate = parseInt(shift?.exchange_rate, 10) || this.getExchangeRate();
        const totalUsd = usd + (khr > 0 ? (khr / rate) : 0);
        const box = document.getElementById('cashMovementMgrAuthBox');
        if (box) {
            box.style.display = (totalUsd > 10.00) ? 'block' : 'none';
        }
    }

    static async handleCashMovementSubmit() {
        if (!this.checkCashierActionAllowed()) return;
        const type = this.currentCashMovementType || 'cash_out';
        const usd = parseFloat(document.getElementById('cashMovementUsdInput')?.value || 0);
        const khr = parseInt(document.getElementById('cashMovementKhrInput')?.value || 0);
        const reason = document.getElementById('cashMovementReasonInput')?.value.trim();

        if (usd <= 0 && khr <= 0) {
            this.showAppAlert('Please enter an amount in USD or KHR.', 'warning', 'Amount Required');
            return;
        }
        if (!reason) {
            this.showAppAlert('Please enter a reason or description for this cash movement.', 'warning', 'Reason Required');
            return;
        }

        const shift = this.activeShift || PosStorage.getCurrentShift();
        const rate = parseInt(shift?.exchange_rate, 10) || this.getExchangeRate();
        const totalUsd = usd + (khr > 0 ? (khr / rate) : 0);
        let mgrUser = '';
        let mgrPin = '';

        if (type === 'cash_out' && totalUsd > 10.00) {
            mgrUser = document.getElementById('cashMovementMgrUser')?.value.trim();
            mgrPin = document.getElementById('cashMovementMgrPin')?.value.trim();
            if (!mgrUser || !mgrPin) {
                this.showAppAlert('Manager username and PIN are required for Cash Out greater than $10.', 'warning', 'Manager PIN Required');
                return;
            }
        }

        const btn = document.getElementById('btnSubmitCashMovement');
        if (btn) btn.disabled = true;

        try {
            const res = await PosApi.recordCashMovement({
                type,
                amountUsd: usd,
                amountKhr: khr,
                reason,
                cashierId: this.currentUser.id,
                managerUsername: mgrUser,
                managerPin: mgrPin
            });

            if (res && res.success) {
                document.getElementById('modalCashMovement')?.classList.remove('open');
                this.showAppAlert(res.message || 'Cash movement recorded successfully.', 'success', 'Success');

                // Print thermal voucher slip
                if (window.PosThermalPrinter && PosThermalPrinter.printCashMovementSlip) {
                    const shop = PosConfig.get()?.shop || {};
                    PosThermalPrinter.printCashMovementSlip({
                        type,
                        amount_usd: usd,
                        amount_khr: khr,
                        reason,
                        event_uid: res.event_uid,
                        shift_id: res.shift_id || shift?.id,
                        cashier_name: res.cashier_name || this.currentUser.full_name,
                        manager_name: res.manager_name || (mgrUser || null),
                        created_at: res.created_at || new Date().toISOString(),
                        shop
                    });
                }

                // Refresh shift status
                await this.checkCashierShift();
            } else {
                this.showAppAlert(res?.error || 'Failed to record cash movement.', 'danger', 'Error');
            }
        } catch (err) {
            this.showAppAlert(err.message || 'Failed to record cash movement.', 'danger', 'Error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // 3. Open Drawer (No Sale)
    static showOpenDrawerModal() {
        if (!this.checkCashierActionAllowed()) return;
        document.getElementById('openDrawerReasonInput').value = '';
        document.getElementById('openDrawerMgrUser').value = '';
        document.getElementById('openDrawerMgrPin').value = '';
        document.getElementById('modalOpenDrawerPrompt')?.classList.add('open');
    }

    static async handleOpenDrawerSubmit() {
        if (!this.checkCashierActionAllowed()) return;
        const reason = document.getElementById('openDrawerReasonInput')?.value.trim();
        const mgrUser = document.getElementById('openDrawerMgrUser')?.value.trim();
        const mgrPin = document.getElementById('openDrawerMgrPin')?.value.trim();

        if (!reason) {
            this.showAppAlert('Please enter a reason for opening the drawer without a sale.', 'warning', 'Reason Required');
            return;
        }
        if (!mgrUser || !mgrPin) {
            this.showAppAlert('Manager username and PIN are required.', 'warning', 'Manager PIN Required');
            return;
        }

        const btn = document.getElementById('btnSubmitOpenDrawer');
        if (btn) btn.disabled = true;

        try {
            const res = await PosApi.openDrawerNoSale({
                reason,
                managerUsername: mgrUser,
                managerPin: mgrPin,
                cashierId: this.currentUser.id
            });

            if (res && res.success) {
                document.getElementById('modalOpenDrawerPrompt')?.classList.remove('open');
                this.showAppAlert(res.message || 'Cash drawer opened and logged.', 'success', 'Drawer Opened');

                // Send drawer kick command to thermal printer
                if (window.PosThermalPrinter) {
                    const kickBytes = new Uint8Array([0x1B, 0x70, 0x00, 0x19, 0xFA]);
                    PosThermalPrinter.sendPayload(kickBytes).catch(e => console.warn('Drawer kick signal error:', e));
                }
            } else {
                this.showAppAlert(res?.error || 'Failed to open drawer.', 'danger', 'Error');
            }
        } catch (err) {
            this.showAppAlert(err.message || 'Failed to open drawer.', 'danger', 'Error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // 4. Void Receipt
    static async showVoidReceiptModal() {
        if (!this.checkCashierActionAllowed()) return;
        this.selectedVoidOrder = null;
        document.getElementById('voidSelectedOrderInfo').style.display = 'none';
        document.getElementById('voidOrderSearchInput').value = '';
        document.getElementById('voidReasonInput').value = '';
        document.getElementById('voidMgrUser').value = '';
        document.getElementById('voidMgrPin').value = '';
        document.getElementById('modalVoidPrompt')?.classList.add('open');
        await this.loadVoidOrdersList();
    }

    static async loadVoidOrdersList() {
        const container = document.getElementById('voidOrdersListContainer');
        if (!container) return;
        container.innerHTML = '<div style="padding: 1rem; text-align: center; color: var(--text-muted); font-size: 0.85rem;"><i class="fa-solid fa-spinner fa-spin"></i> Loading today orders...</div>';

        try {
            const res = await PosApi.getTodayOrders();
            const orders = (res && res.orders) ? res.orders : (Array.isArray(res) ? res : []);
            this.cachedVoidOrders = orders.filter(o => o.status !== 'cancelled');
            this.renderVoidOrdersList(this.cachedVoidOrders);
        } catch (err) {
            container.innerHTML = `<div style="padding: 1rem; text-align: center; color: #dc2626; font-size: 0.85rem;">Failed to load orders: ${err.message}</div>`;
        }
    }

    static renderVoidOrdersList(orders) {
        const container = document.getElementById('voidOrdersListContainer');
        if (!container) return;
        if (!orders || orders.length === 0) {
            container.innerHTML = '<div style="padding: 1rem; text-align: center; color: var(--text-muted); font-size: 0.85rem;">No active orders found for today.</div>';
            return;
        }

        container.innerHTML = orders.slice(0, 15).map(o => `
            <div class="void-order-row" data-order-id="${parseInt(o.id, 10) || 0}" style="padding: 8px 12px; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; cursor: pointer; transition: background 0.15s ease;">
                <div>
                    <div style="font-weight: 800; font-size: 0.88rem; color: var(--text-main);">#${this.escapeHtml(String(o.order_number || ''))} • <span style="color: var(--primary);">${this.escapeHtml(o.plate_number || 'No Plate')}</span></div>
                    <div style="font-size: 0.74rem; color: var(--text-muted);">${this.escapeHtml(o.customer_name || 'Walk-in')} • ${o.created_at ? this.escapeHtml(new Date(o.created_at.replace(/-/g, '/')).toLocaleTimeString()) : ''}</div>
                </div>
                <div style="text-align: right;">
                    <div style="font-weight: 850; font-size: 0.92rem; color: #059669;">$${parseFloat(o.total_usd || 0).toFixed(2)}</div>
                    <span style="font-size: 0.7rem; padding: 1px 6px; border-radius: 4px; background: #f1f5f9; color: #475569; text-transform: uppercase;">${this.escapeHtml(o.payment_method || 'Cash')}</span>
                </div>
            </div>
        `).join('');

        container.querySelectorAll('.void-order-row').forEach(row => {
            row.addEventListener('click', () => {
                const oid = parseInt(row.dataset.orderId);
                const ord = this.cachedVoidOrders.find(o => o.id === oid);
                if (ord) this.selectOrderForVoid(ord, row);
            });
        });
    }

    static selectOrderForVoid(order, selectedRow) {
        this.selectedVoidOrder = order;
        document.querySelectorAll('.void-order-row').forEach(r => r.style.background = 'transparent');
        if (selectedRow) selectedRow.style.background = '#fef2f2';

        const infoBox = document.getElementById('voidSelectedOrderInfo');
        if (infoBox) {
            infoBox.style.display = 'block';
            document.getElementById('voidSelectedOrderNum').textContent = `#${order.order_number}`;
            document.getElementById('voidSelectedOrderTotal').textContent = `$${parseFloat(order.total_usd || 0).toFixed(2)} USD`;
            document.getElementById('voidSelectedOrderDetails').textContent = `Plate: ${order.plate_number || 'N/A'} • Payment: ${order.payment_method || 'Cash'} • Items: ${order.item_names || 'Services'}`;
        }
    }

    static filterVoidOrdersList(query) {
        if (!this.cachedVoidOrders) return;
        const q = (query || '').toLowerCase().trim();
        if (!q) {
            this.renderVoidOrdersList(this.cachedVoidOrders);
            return;
        }
        const filtered = this.cachedVoidOrders.filter(o =>
            (o.order_number || '').toLowerCase().includes(q) ||
            (o.plate_number || '').toLowerCase().includes(q) ||
            (o.customer_name || '').toLowerCase().includes(q)
        );
        this.renderVoidOrdersList(filtered);
    }

    static async handleVoidSubmit() {
        if (!this.checkCashierActionAllowed()) return;
        if (!this.selectedVoidOrder) {
            this.showAppAlert('Please select an order to void.', 'warning', 'Select Order');
            return;
        }
        const reason = document.getElementById('voidReasonInput')?.value.trim();
        const mgrUser = document.getElementById('voidMgrUser')?.value.trim();
        const mgrPin = document.getElementById('voidMgrPin')?.value.trim();

        if (!reason || reason.length < 5) {
            this.showAppAlert('Reason for cancellation must be at least 5 characters.', 'warning', 'Reason Too Short');
            return;
        }
        if (!mgrUser || !mgrPin) {
            this.showAppAlert('Manager username and PIN are required to authorize voiding.', 'warning', 'Manager PIN Required');
            return;
        }

        const btn = document.getElementById('btnSubmitVoid');
        if (btn) btn.disabled = true;

        try {
            const shift = this.activeShift || PosStorage.getCurrentShift();
            const res = await PosApi.cancelOrder(
                this.selectedVoidOrder.id,
                this.selectedVoidOrder.order_number,
                reason,
                mgrUser,
                mgrPin
            );

            if (res && res.success) {
                document.getElementById('modalVoidPrompt')?.classList.remove('open');
                this.showAppAlert(res.message || 'Order voided and stock restored successfully.', 'success', 'Order Voided');

                // Print Void Thermal Slip
                if (window.PosThermalPrinter && PosThermalPrinter.printVoidSlip) {
                    const shop = PosConfig.get()?.shop || {};
                    PosThermalPrinter.printVoidSlip({
                        order_number: this.selectedVoidOrder.order_number,
                        plate_number: this.selectedVoidOrder.plate_number,
                        total_usd: this.selectedVoidOrder.total_usd,
                        shift_id: shift?.id,
                        reason: reason,
                        cashier_name: this.currentUser.full_name,
                        manager_name: mgrUser,
                        cancelled_at: new Date().toISOString(),
                        shop
                    });
                }

                // The cancellation is already committed. Refresh dependent POS views
                // without turning a refresh failure into a failed-void message.
                try {
                    await Promise.allSettled([
                        this.refreshCatalogSilently(false),
                        this.renderJobQueue(),
                        this.renderTodayOrders(),
                        this.renderDailyClose(),
                        this.checkCashierShift()
                    ]);
                } catch (refreshError) {
                    console.warn('Void completed, but one or more POS views could not refresh:', refreshError);
                }
            } else {
                this.showAppAlert(res?.error || 'Failed to void order.', 'danger', 'Error');
            }
        } catch (err) {
            this.showAppAlert(err.message || 'Failed to void order.', 'danger', 'Error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // 5. Reprint Receipt
    static async showReprintReceiptModal() {
        if (!this.checkCashierActionAllowed()) return;
        document.getElementById('reprintOrderSearchInput').value = '';
        document.getElementById('modalReprintPrompt')?.classList.add('open');
        await this.loadReprintOrdersList();
    }

    static async loadReprintOrdersList() {
        const container = document.getElementById('reprintOrdersListContainer');
        if (!container) return;
        container.innerHTML = '<div style="padding: 1rem; text-align: center; color: var(--text-muted); font-size: 0.85rem;"><i class="fa-solid fa-spinner fa-spin"></i> Loading paid orders...</div>';

        try {
            const res = await PosApi.getTodayOrders();
            const orders = (res && res.orders) ? res.orders : (Array.isArray(res) ? res : []);
            this.cachedReprintOrders = orders.filter(o => o.status === 'paid' || o.payment_status === 'paid');
            this.renderReprintOrdersList(this.cachedReprintOrders);
        } catch (err) {
            container.innerHTML = `<div style="padding: 1rem; text-align: center; color: #dc2626; font-size: 0.85rem;">Failed to load orders: ${err.message}</div>`;
        }
    }

    static renderReprintOrdersList(orders) {
        const container = document.getElementById('reprintOrdersListContainer');
        if (!container) return;
        if (!orders || orders.length === 0) {
            container.innerHTML = '<div style="padding: 1rem; text-align: center; color: var(--text-muted); font-size: 0.85rem;">No paid orders found for today.</div>';
            return;
        }

        container.innerHTML = orders.slice(0, 15).map(o => `
            <div style="padding: 10px 12px; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center;">
                <div>
                    <div style="font-weight: 800; font-size: 0.88rem; color: var(--text-main);">#${this.escapeHtml(String(o.order_number || ''))} • <span style="color: var(--primary);">${this.escapeHtml(o.plate_number || 'No Plate')}</span></div>
                    <div style="font-size: 0.74rem; color: var(--text-muted);">${this.escapeHtml(o.customer_name || 'Walk-in')} • $${parseFloat(o.total_usd || 0).toFixed(2)} • ${o.created_at ? this.escapeHtml(new Date(o.created_at.replace(/-/g, '/')).toLocaleTimeString()) : ''}</div>
                </div>
                <button type="button" class="btn btn-sm btn-primary btn-reprint-item" data-order-id="${parseInt(o.id, 10) || 0}" style="background: #0284c7; border-color: #0284c7; font-weight: 700; padding: 4px 10px; font-size: 0.8rem; display: inline-flex; align-items: center; gap: 5px;">
                    <i class="fa-solid fa-print"></i> Reprint
                </button>
            </div>
        `).join('');

        container.querySelectorAll('.btn-reprint-item').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const oid = parseInt(btn.dataset.orderId);
                this.executeReprintOrder(oid, btn);
            });
        });
    }

    static filterReprintOrdersList(query) {
        if (!this.cachedReprintOrders) return;
        const q = (query || '').toLowerCase().trim();
        if (!q) {
            this.renderReprintOrdersList(this.cachedReprintOrders);
            return;
        }
        const filtered = this.cachedReprintOrders.filter(o =>
            (o.order_number || '').toLowerCase().includes(q) ||
            (o.plate_number || '').toLowerCase().includes(q) ||
            (o.customer_name || '').toLowerCase().includes(q)
        );
        this.renderReprintOrdersList(filtered);
    }

    static async executeReprintOrder(orderId, btn) {
        if (!this.checkCashierActionAllowed()) return;
        if (btn) btn.disabled = true;

        try {
            const res = await PosApi.reprintReceipt(orderId, '', this.currentUser.id);
            if (res && res.success && res.order) {
                // Thermal print receipt with isReprint: true
                if (window.PosThermalPrinter) {
                    await PosThermalPrinter.printReceipt(res.order, { isReprint: true });
                }
                this.showAppAlert(`Receipt for Order #${res.order.order_number} reprinted successfully.`, 'success', 'Reprint Complete');
                document.getElementById('modalReprintPrompt')?.classList.remove('open');
            } else {
                this.showAppAlert(res?.error || 'Failed to reprint receipt.', 'danger', 'Error');
            }
        } catch (err) {
            this.showAppAlert(err.message || 'Failed to reprint receipt.', 'danger', 'Error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // 6. Edit Opening Float
    static showEditOpeningFloatModal() {
        if (!this.checkCashierActionAllowed()) return;
        const shift = this.activeShift || PosStorage.getCurrentShift();
        const curUsd = parseFloat(shift?.opening_cash_usd || 0).toFixed(2);
        const curKhr = parseInt(shift?.opening_cash_khr || 0).toLocaleString();

        const curDisplay = document.getElementById('editFloatCurrentDisplay');
        if (curDisplay) curDisplay.textContent = `$${curUsd} USD / ${curKhr} ៛`;

        document.getElementById('editFloatUsdInput').value = curUsd;
        document.getElementById('editFloatKhrInput').value = shift?.opening_cash_khr || 0;
        document.getElementById('editFloatReasonInput').value = '';
        document.getElementById('editFloatMgrUser').value = '';
        document.getElementById('editFloatMgrPin').value = '';

        document.getElementById('modalEditOpeningFloat')?.classList.add('open');
    }

    static async handleEditOpeningFloatSubmit() {
        if (!this.checkCashierActionAllowed()) return;
        const usd = parseFloat(document.getElementById('editFloatUsdInput')?.value || 0);
        const khr = parseInt(document.getElementById('editFloatKhrInput')?.value || 0);
        const reason = document.getElementById('editFloatReasonInput')?.value.trim();
        const mgrUser = document.getElementById('editFloatMgrUser')?.value.trim();
        const mgrPin = document.getElementById('editFloatMgrPin')?.value.trim();

        if (usd < 0 || khr < 0) {
            this.showAppAlert('Opening float amount cannot be negative.', 'warning', 'Invalid Amount');
            return;
        }
        if (!reason) {
            this.showAppAlert('Reason for adjusting opening float is required.', 'warning', 'Reason Required');
            return;
        }
        if (!mgrUser || !mgrPin) {
            this.showAppAlert('Manager username and PIN are required.', 'warning', 'Manager PIN Required');
            return;
        }

        const btn = document.getElementById('btnSubmitEditFloat');
        if (btn) btn.disabled = true;

        try {
            const res = await PosApi.editOpeningFloat({
                openingCashUsd: usd,
                openingCashKhr: khr,
                reason,
                managerUsername: mgrUser,
                managerPin: mgrPin,
                cashierId: this.currentUser.id
            });

            if (res && res.success) {
                document.getElementById('modalEditOpeningFloat')?.classList.remove('open');
                this.showAppAlert(res.message || 'Opening float updated successfully.', 'success', 'Float Updated');

                // Update local shift
                if (this.activeShift) {
                    this.activeShift.opening_cash_usd = usd;
                    this.activeShift.opening_cash_khr = khr;
                    PosStorage.setCurrentShift(this.activeShift);
                    this.updateShiftStatusBadge('active', this.activeShift);
                }

                // Print reprint of Open Float Slip
                if (res.shift_id && window.PosThermalPrinter && PosThermalPrinter.printOpenShiftSlip) {
                    PosApi.getOpenShiftSlip(res.shift_id).then(slipRes => {
                        if (slipRes && slipRes.slip) {
                            PosThermalPrinter.printOpenShiftSlip(slipRes.slip);
                        }
                    }).catch(e => console.warn('Reprint open shift slip failed:', e));
                }
            } else {
                this.showAppAlert(res?.error || 'Failed to edit opening float.', 'danger', 'Error');
            }
        } catch (err) {
            this.showAppAlert(err.message || 'Failed to edit opening float.', 'danger', 'Error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // 7. Lock Screen
    static handleActionLockScreen() {
        this.handleLogout(true);
    }

    // 8. Switch User (Shift Handover)
    static handleActionSwitchUser() {
        if (!this.checkCashierActionAllowed()) return;
        this.showEndShiftModal('handover');
    }

    // 9. End Shift
    static handleActionEndShift() {
        if (!this.checkCashierActionAllowed()) return;
        this.showEndShiftModal('solo');
    }

    // 10. End Day
    static handleActionEndDay() {
        if (this.shiftBadgeState === 'day_closed' || this.isDayClosed) {
            this.showAppAlert('Business day is already closed.', 'info', 'Day Closed');
            return;
        }
        document.getElementById('modalCashierActions')?.classList.remove('open');
        this.showEndDayModal();
    }

}

// Expose globally
window.PosApp = PosApp;

// Auto initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => {
    PosApp.init();
});

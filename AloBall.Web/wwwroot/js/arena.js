(() => {
    const trigger = document.querySelector('.menu-trigger');
    const sidebar = document.querySelector('.arena-sidebar');
    const mobileMenu = window.matchMedia('(max-width: 991px)');
    const navGroups = [...document.querySelectorAll('.primary-nav .nav-group')];

    function setGroupOpen(target, open) {
        navGroups.forEach(group => {
            const shouldOpen = group === target ? open : false;
            group.classList.toggle('is-open', shouldOpen);
            group.querySelector('.nav-group-trigger')?.setAttribute('aria-expanded', String(shouldOpen));
        });
    }

    navGroups.forEach(group => {
        const groupBtn = group.querySelector('.nav-group-trigger');
        groupBtn?.addEventListener('click', () => {
            const nextOpen = !group.classList.contains('is-open');
            setGroupOpen(group, nextOpen);
            if (!nextOpen) groupBtn.blur();
        });
        group.addEventListener('mouseenter', () => {
            if (mobileMenu.matches) return;
            navGroups.forEach(other => {
                if (other !== group && other.classList.contains('is-open')) {
                    other.classList.remove('is-open');
                    other.querySelector('.nav-group-trigger')?.setAttribute('aria-expanded', 'false');
                }
            });
        });
    });

    document.addEventListener('click', event => {
        if (!sidebar || sidebar.contains(event.target)) return;
        setGroupOpen(null, false);
    });

    function syncSidebar() {
        const hidden = mobileMenu.matches && !document.body.classList.contains('menu-open');
        if (sidebar) sidebar.inert = hidden;
        sidebar?.setAttribute('aria-hidden', String(hidden));
    }
    function setMenu(open) {
        document.body.classList.toggle('menu-open', open);
        trigger?.setAttribute('aria-expanded', String(open));
        if (open && mobileMenu.matches && !navGroups.some(g => g.classList.contains('is-open'))) {
            const preferred = navGroups.find(g => g.classList.contains('has-active')) || navGroups[0];
            if (preferred) setGroupOpen(preferred, true);
        }
        syncSidebar();
        if (open) sidebar?.querySelector('a,button')?.focus();
        else trigger?.focus();
    }
    trigger?.addEventListener('click', () => setMenu(!document.body.classList.contains('menu-open')));
    document.querySelectorAll('.sidebar-close,.sidebar-scrim').forEach(button => button.addEventListener('click', () => setMenu(false)));
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            if (document.body.classList.contains('menu-open')) setMenu(false);
            else setGroupOpen(null, false);
            return;
        }
        if (!document.body.classList.contains('menu-open')) return;
        if (event.key === 'Tab') {
            const items = [...sidebar.querySelectorAll('a,button')].filter(el => el.offsetParent !== null);
            const first = items[0], last = items[items.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
    });
    sidebar?.querySelectorAll('a').forEach(link => link.addEventListener('click', () => {
        setGroupOpen(null, false);
        document.body.classList.remove('menu-open');
        trigger?.setAttribute('aria-expanded', 'false');
        syncSidebar();
    }));
    mobileMenu.addEventListener('change', () => {
        setGroupOpen(null, false);
        document.body.classList.remove('menu-open');
        trigger?.setAttribute('aria-expanded', 'false');
        syncSidebar();
    });
    syncSidebar();
    document.querySelectorAll('i.bi').forEach(icon => icon.setAttribute('aria-hidden', 'true'));
    document.querySelectorAll('.btn-close:not([aria-label])').forEach(button => button.setAttribute('aria-label', 'Đóng'));
    if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));

    /* ---- Hoist Bootstrap modals to document.body to escape backdrop-filter stacking contexts ---- */
    function hoistModalToBody(modalEl) {
        if (!modalEl || modalEl.parentElement === document.body) return;
        // Don't detach a modal if it sits inside an outer <form>
        if (modalEl.closest('form')) return;
        document.body.appendChild(modalEl);
    }
    document.querySelectorAll('.modal').forEach(hoistModalToBody);
    document.addEventListener('show.bs.modal', (event) => {
        hoistModalToBody(event.target);
        // Remove any stale orphaned backdrop left by rapid modal switches
        if (!document.querySelector('.modal.show')) {
            document.querySelectorAll('.modal-backdrop').forEach(b => b.remove());
        }
    }, true);
    document.addEventListener('hidden.bs.modal', () => {
        setTimeout(() => {
            if (!document.querySelector('.modal.show')) {
                document.querySelectorAll('.modal-backdrop').forEach(b => b.remove());
                document.body.classList.remove('modal-open');
                document.body.style.overflow = '';
                document.body.style.paddingRight = '';
            }
        }, 60);
    }, true);

    /* ---- Resilient Clipboard Helper (works in Zalo in-app browser & iOS Safari) ---- */
    window.aloballCopyText = function (text) {
        if (!text) return Promise.reject(new Error('Empty text'));
        if (navigator.clipboard && window.isSecureContext) {
            return navigator.clipboard.writeText(text).catch(() => fallbackExecCopy(text));
        }
        return fallbackExecCopy(text);
    };
    function fallbackExecCopy(text) {
        return new Promise((resolve, reject) => {
            try {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.setAttribute('readonly', '');
                ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
                document.body.appendChild(ta);
                ta.focus();
                ta.select();
                const ok = document.execCommand('copy');
                ta.remove();
                if (ok) resolve();
                else reject(new Error('Copy failed'));
            } catch (e) {
                reject(e);
            }
        });
    }

    /* ---- Double-Submit Protection on POST Forms (prevents accidental duplicate submissions on slow 4G) ---- */
    document.addEventListener('submit', (event) => {
        const form = event.target;
        if (!(form instanceof HTMLFormElement)) return;
        if ((form.method || '').toLowerCase() !== 'post' || form.hasAttribute('data-no-disable')) return;
        if (event.defaultPrevented) return;
        if (form.dataset.submitting === '1') {
            event.preventDefault();
            return;
        }
        form.dataset.submitting = '1';
        const btn = event.submitter || form.querySelector('button[type="submit"], input[type="submit"]');
        if (btn && !btn.disabled) {
            btn.dataset.origDisabled = '0';
            btn.disabled = true;
            btn.classList.add('is-submitting');
            setTimeout(() => {
                delete form.dataset.submitting;
                btn.disabled = false;
                btn.classList.remove('is-submitting');
            }, 8000);
        }
    });
    window.addEventListener('pageshow', () => {
        document.querySelectorAll('form[data-submitting="1"]').forEach(f => delete f.dataset.submitting);
        document.querySelectorAll('.is-submitting').forEach(b => {
            b.disabled = false;
            b.classList.remove('is-submitting');
        });
    });

    /* ---- Theme toggle ---- */
    document.querySelectorAll('.ab-theme-toggle').forEach(btn => {
        btn.addEventListener('click', () => {
            const html = document.documentElement;
            const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
            html.setAttribute('data-theme', next);
            localStorage.setItem('aloball-theme', next);
            /* Update meta theme-color */
            const meta = document.querySelector('meta[name="theme-color"]');
            if (meta) meta.content = next === 'dark' ? '#05080B' : '#F8FAFC';
        });
    });
})();

// Client script of the guss_add_file UI page. Runs in the "Add new file" dialog
// of the GUSS page and talks to it with postMessage ({ gussDialog: type }): it
// sends 'ready', gets 'show' (the configured file types) on every open, and
// sends 'resize' (its height), 'newRecord' (the chosen type) and 'close'.
(function () {
    var inModal = window.parent !== window;

    function $(id) {
        return document.getElementById(id);
    }

    function post(message) {
        if (inModal) {
            window.parent.postMessage(message, window.location.origin);
        }
    }

    function reportHeight() {
        var box = $('guss_add');
        post({ gussDialog: 'resize', height: box.offsetTop + box.offsetHeight });
    }

    function itemButton(item) {
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'guss-add-item';

        var icon = document.createElement('span');
        icon.className = 'guss-add-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.textContent = item.icon || '📄';

        var text = document.createElement('span');
        text.className = 'guss-add-text';
        var label = document.createElement('span');
        label.className = 'guss-add-label';
        label.textContent = item.label;
        var table = document.createElement('span');
        table.className = 'guss-add-table';
        table.textContent = item.tableName;
        text.appendChild(label);
        text.appendChild(table);

        button.appendChild(icon);
        button.appendChild(text);
        button.addEventListener('click', function () {
            post({ gussDialog: 'newRecord', label: item.label, tableName: item.tableName });
        });
        return button;
    }

    function render(items) {
        var list = $('guss_add_list');
        list.innerHTML = '';
        items.forEach(function (item) {
            if (item && item.label && item.tableName) {
                list.appendChild(itemButton(item));
            }
        });
        $('guss_add_choose').hidden = !list.firstChild;
        $('guss_add_empty').hidden = !!list.firstChild;
        reportHeight();
        if (list.firstChild) {
            list.firstChild.focus();
        }
    }

    function onMessage(event) {
        var data = event.data || {};
        if (event.origin !== window.location.origin || event.source !== window.parent || data.gussDialog !== 'show') {
            return;
        }
        var items = (data.data || {}).items;
        render(Array.isArray(items) ? items : []);
    }

    function init() {
        if (!inModal) {
            $('guss_add_standalone').hidden = false;
            return;
        }
        document.documentElement.className += ' guss-in-modal';
        window.addEventListener('message', onMessage);
        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape') {
                post({ gussDialog: 'close' });
            }
        });
        if (window.ResizeObserver) {
            new window.ResizeObserver(reportHeight).observe($('guss_add'));
        } else {
            window.addEventListener('resize', reportHeight);
        }
        post({ gussDialog: 'ready' });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();

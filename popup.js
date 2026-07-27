document.addEventListener('DOMContentLoaded', () => {
    const tabChannelsBtn = document.getElementById('tab-channels-btn');
    const tabTelegramBtn = document.getElementById('tab-telegram-btn');
    const tabChannels = document.getElementById('tab-channels');
    const tabTelegram = document.getElementById('tab-telegram');

    const contentList = document.getElementById('contentList');
    const clearBtn = document.getElementById('clearBtn');
    const storageInfo = document.getElementById('storage-info');
    const syncInfo = document.getElementById('sync-info');

    let currentTab = 'channels';

    const tabButtons = [tabChannelsBtn, tabTelegramBtn];
    const tabPanels = [tabChannels, tabTelegram];

    function switchTab(tabName) {
        currentTab = tabName;
        const activeIndex = { channels: 0, telegram: 1 }[tabName] ?? 0;
        tabButtons.forEach((btn, i) => {
            if (btn) btn.classList.toggle('active', i === activeIndex);
        });
        tabPanels.forEach((panel, i) => {
            if (panel) panel.classList.toggle('active', i === activeIndex);
        });
        if (tabName === 'telegram') {
            loadSettings();
        } else {
            init();
        }
    }

    if (tabChannelsBtn) tabChannelsBtn.addEventListener('click', () => switchTab('channels'));
    if (tabTelegramBtn) tabTelegramBtn.addEventListener('click', () => switchTab('telegram'));

    const DEFAULT_API_ENDPOINT = 'https://seeding-api.gmasocial.net';
    const apiEndpointInput = document.getElementById('apiEndpoint');
    const apiKeyInput = document.getElementById('apiKey');
    const saveSettingsBtn = document.getElementById('saveSettingsBtn');
    const settingsStatus = document.getElementById('settingsStatus');

    function setSettingsStatus(message, isError) {
        if (!settingsStatus) return;
        settingsStatus.textContent = message;
        settingsStatus.style.color = isError ? '#ff8a80' : 'var(--accent-green)';
    }

    function loadSettings() {
        chrome.storage.local.get(
            { apiEndpoint: '', apiKey: '' },
            (result) => {
                if (apiEndpointInput) {
                    apiEndpointInput.value =
                        result.apiEndpoint || DEFAULT_API_ENDPOINT;
                }
                if (apiKeyInput) {
                    apiKeyInput.value = result.apiKey || '';
                }
            },
        );
    }

    function saveSettings() {
        const endpoint =
            apiEndpointInput?.value.trim() || DEFAULT_API_ENDPOINT;
        return new Promise((resolve) => {
            chrome.storage.local.set(
                {
                    apiEndpoint: endpoint.replace(/\/+$/, ''),
                    apiKey: apiKeyInput?.value.trim() || '',
                },
                () => resolve(),
            );
        });
    }

    if (saveSettingsBtn) {
        saveSettingsBtn.addEventListener('click', async () => {
            await saveSettings();
            setSettingsStatus('Đã lưu cấu hình API.', false);
        });
    }

    function timeAgo(dateString) {
        if (!dateString) return 'Vừa xong';
        const date = new Date(dateString);
        const now = new Date();
        const seconds = Math.floor((now - date) / 1000);
        
        if (seconds < 5) return 'Vừa xong';
        if (seconds < 60) return `${seconds} giây trước`;
        
        const minutes = Math.floor(seconds / 60);
        if (minutes < 60) return `${minutes} phút trước`;
        
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `${hours} giờ trước`;
        
        return date.toLocaleTimeString('vi-VN') + ' ' + date.toLocaleDateString('vi-VN');
    }

    function displayChannelName(channel, realtimeTasks) {
        const id = channel.channelId || '';
        const tasks = Array.isArray(realtimeTasks) ? realtimeTasks : [];
        const task = tasks.find(t => t.channel_id === id);

        // Tên kênh: ưu tiên channel.channelName → task.channel_name
        let name = (channel.channelName || '').trim();
        if ((!name || name === id) && task?.channel_name && task.channel_name !== id) {
            name = task.channel_name;
        }

        // Tên video: lấy từ history gần nhất
        const videos = channel.history?.[0]?.videosSummary || [];
        const videoTitle = videos.length > 0
            ? (videos[0].title || '').trim()
            : '';

        const displayName = (name && name !== id) ? name : id;
        const hasName = name && name !== id;

        return {
            title: displayName,
            subtitle: `ID: ${id}`,
            videoTitle,
            hasName,
        };
    }

    function channelIdFromStudioUrl(url) {
        const text = String(url || '');
        if (typeof AuthLogoutUtils !== 'undefined') {
            if (!AuthLogoutUtils.isStudioRealtimeAnalyticsUrl(text)) return null;
            return (
                AuthLogoutUtils.resolveChannelIdFromStudioUrl(text) ||
                AuthLogoutUtils.extractChannelIdFromStudioUrl(text)
            );
        }
        const m = text.match(/studio\.youtube\.com\/channel\/([^/?#]+)/i);
        if (!m) return null;
        const segment = decodeURIComponent(m[1]);
        return segment.startsWith('UC') ? segment : null;
    }

    function channelsForDisplay(storedChannels, openChannelIds, realtimeTasks) {
        const all = normalizeChannelsMap(storedChannels);
        const tasksArr = Array.isArray(realtimeTasks) ? realtimeTasks : [];
        const channelsWithTasks = new Set(tasksArr.map(t => t.channel_id).filter(Boolean));

        const filtered = {};
        for (const [id, ch] of Object.entries(all)) {
            if (!id.startsWith('UC')) continue;
            const isOpen = openChannelIds.has(id);
            const hasTasks = channelsWithTasks.has(id);
            // Chỉ hiển thị kênh đang có đơn realtime
            if (hasTasks) {
                filtered[id] = ch;
            }
        }
        return filtered;
    }

    function normalizeChannelsMap(channels) {
        const merged = {};
        for (const [key, ch] of Object.entries(channels || {})) {
            const id =
                (typeof AuthLogoutUtils !== 'undefined'
                    ? AuthLogoutUtils.normalizeChannelId(key) ||
                      AuthLogoutUtils.normalizeChannelId(ch.channelId)
                    : null) || key;
            if (!id || !id.startsWith('UC')) continue;
            const prev = merged[id];
            merged[id] = {
                ...prev,
                ...ch,
                channelId: id,
                channelName: (ch.channelName && ch.channelName !== key
                    ? ch.channelName
                    : prev?.channelName) || ch.channelName || '',
            };
        }
        return merged;
    }

    const SYNC_REASON_LABELS = {
        no_api_config: 'Chưa cấu hình API',
        no_tasks: 'Chưa có đơn realtime',
        no_active_channels: 'Kênh chưa active (cần analytics 10 phút)',
        no_payload: 'Chưa có view từ Studio',
        dedup: 'View chưa đổi',
        success: 'OK',
        error: 'Lỗi gửi API',
    };

    function renderSyncInfo(lastSubmitTime, lastSubmitStatus, syncStatus, lastTaskFetch) {
        if (!syncInfo) return;

        const reason = syncStatus?.reason || '';
        const detail = syncStatus?.detail || '';
        const reasonLabel = SYNC_REASON_LABELS[reason] || reason;

        if (lastSubmitTime) {
            const submitTimeAgo = timeAgo(lastSubmitTime);
            const isSuccess =
                lastSubmitStatus &&
                (lastSubmitStatus.toLowerCase().includes('success') ||
                    lastSubmitStatus === 'Success');
            let text = `Đã gửi API: ${submitTimeAgo} (${lastSubmitStatus || 'Success'})`;
            if (reason === 'dedup') {
                text += ' · view chưa đổi';
            } else if (reason && reason !== 'success' && detail) {
                text += ` · ${reasonLabel}: ${detail}`;
            } else if (reason && reason !== 'success' && reasonLabel) {
                text += ` · ${reasonLabel}`;
            }
            syncInfo.textContent = text;
            syncInfo.style.color = isSuccess ? 'var(--accent-green)' : '#ff8a80';
            return;
        }

        if (lastTaskFetch) {
            syncInfo.textContent = `Đã lấy đơn: ${timeAgo(lastTaskFetch)} · Chờ gửi view${detail ? ` (${detail})` : reasonLabel ? ` (${reasonLabel})` : ''}`;
            syncInfo.style.color = 'var(--text-muted)';
            return;
        }

        syncInfo.textContent = detail
            ? `Chờ gửi API · ${reasonLabel}: ${detail}`
            : reasonLabel
              ? `Chờ gửi API · ${reasonLabel}`
              : 'Chờ gửi API realtime...';
        syncInfo.style.color = 'var(--text-muted)';
    }

    function buildTabCard(entry, channels, realtimeTasks) {
        const { channelId, isVideo, videoId, lastActive } = entry;
        const ch = channels[channelId] || {};
        const tasks = Array.isArray(realtimeTasks) ? realtimeTasks : [];
        const task = tasks.find(t => t.channel_id === channelId);
        const hasTasks = Boolean(task);

        // Tên kênh
        let channelName = (ch.channelName || '').trim();
        if ((!channelName || channelName === channelId) && task?.channel_name) {
            channelName = task.channel_name;
        }
        const displayName = (channelName && channelName !== channelId) ? channelName : channelId;
        const hasName = channelName && channelName !== channelId;
        const nameStyle = hasName ? '' : 'font-family:monospace; font-size:11px;';

        // Tiêu đề video (cho tab video detail)
        let videoTitle = '';
        if (isVideo) {
            const videos = ch.history?.[0]?.videosSummary || [];
            const vid = videoId ? videos.find(v => v.videoId === videoId) : videos[0];
            videoTitle = vid?.title || '';
        }

        // Badge loại tab
        const tabBadge = isVideo
            ? `<span style="font-size:9px; background:rgba(126,207,255,0.15); color:#7ecfff; border-radius:3px; padding:1px 5px;">🎬 Video Detail</span>`
            : `<span style="font-size:9px; background:rgba(80,200,120,0.15); color:#50c878; border-radius:3px; padding:1px 5px;">📊 Channel Overview</span>`;

        const videoLine = videoTitle
            ? `<div class="channel-id" style="color:#7ecfff; margin-top:2px;" title="${videoTitle}">🎬 ${videoTitle.length > 44 ? videoTitle.slice(0, 44) + '…' : videoTitle}</div>`
            : '';

        const activeTime = lastActive ? timeAgo(lastActive) : 'Chưa có';
        const taskLine = hasTasks
            ? `<div style="font-size:9px; color:#50c878; margin-top:2px;">✅ ${task.videos?.length || 0} video có đơn</div>`
            : `<div style="font-size:9px; color:#666; margin-top:2px;">Chưa có đơn</div>`;

        const card = document.createElement('div');
        card.className = 'channel-card';
        card.innerHTML = `
            <div style="min-width:0; flex:1;">
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:2px;">
                    <div class="channel-name" style="${nameStyle}">${displayName}</div>
                    ${tabBadge}
                </div>
                ${videoLine}
                ${taskLine}
                <div class="channel-id">${isVideo && videoId ? `Video ID: ${videoId}` : `ID: ${channelId}`}</div>
            </div>
            <div style="text-align:right; flex-shrink:0; margin-left:8px;">
                <div class="status-badge">
                    <span class="pulse-dot" style="width:6px; height:6px; box-shadow:0 0 6px var(--accent-green);"></span> Đang hoạt động
                </div>
                <div style="font-size:9px; color:var(--text-muted); margin-top:4px;">Cập nhật: ${activeTime}</div>
            </div>
        `;
        return card;
    }

    function buildClosedChannelCard(id, ch, realtimeTasks) {
        const tasks = Array.isArray(realtimeTasks) ? realtimeTasks : [];
        const task = tasks.find(t => t.channel_id === id);
        let channelName = (ch.channelName || '').trim();
        if ((!channelName || channelName === id) && task?.channel_name) channelName = task.channel_name;
        const displayName = (channelName && channelName !== id) ? channelName : id;
        const hasName = channelName && channelName !== id;
        const nameStyle = hasName ? '' : 'font-family:monospace; font-size:11px;';

        const card = document.createElement('div');
        card.className = 'channel-card';
        card.style.opacity = '0.75';
        card.style.borderColor = 'rgba(255,193,7,0.35)';
        card.innerHTML = `
            <div style="min-width:0; flex:1;">
                <div class="channel-name" style="color:#ffc107; ${nameStyle}">${displayName}</div>
                <div class="channel-id">ID: ${id}</div>
            </div>
            <div style="text-align:right; flex-shrink:0; margin-left:8px;">
                <div class="status-badge" style="background:rgba(255,193,7,0.12); color:#ffc107;">
                    <span style="width:6px;height:6px;background:#ffc107;border-radius:50%;display:inline-block;"></span> Tab đã đóng
                </div>
                <div style="font-size:9px; color:#a08030; margin-top:4px;">Đóng: ${timeAgo(ch.studioTabClosedAt)}</div>
            </div>
        `;
        return card;
    }

    function renderContent(channels, lastSubmitTime, lastSubmitStatus, openChannelIds, syncStatus, lastTaskFetch, realtimeTasks, tabEntries) {
        const openSet = openChannelIds instanceof Set ? openChannelIds : new Set(openChannelIds || []);
        const tasks = Array.isArray(realtimeTasks) ? realtimeTasks : [];
        const channelsWithTasks = new Set(tasks.map(t => t.channel_id).filter(Boolean));
        const entries = Array.isArray(tabEntries) ? tabEntries : [];

        contentList.innerHTML = '';

        // Hiển thị tất cả tab Studio đang mở (có task hay không)
        const visibleEntries = entries.filter(e => e.channelId);

        // Kênh có task nhưng tab đã đóng (không có trong tabEntries)
        const openTabChannels = new Set(entries.map(e => e.channelId).filter(Boolean));
        const closedWithTasks = Object.entries(channels).filter(([id, ch]) => {
            if (!channelsWithTasks.has(id)) return false;
            if (openTabChannels.has(id)) return false;
            return true;
        });

        const totalCards = visibleEntries.length + closedWithTasks.length;

        if (totalCards === 0) {
            const hasOpenTabs = entries.length > 0 || openSet.size > 0;
            contentList.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">${hasOpenTabs ? '⏳' : '📡'}</div>
                    <div class="empty-text">${hasOpenTabs ? 'Chưa có đơn realtime' : 'Chưa kết nối kênh nào'}</div>
                    <div class="empty-sub">${hasOpenTabs
                        ? 'Tab Studio đang mở nhưng chưa có đơn được phân công. Extension sẽ tự cập nhật khi có đơn mới.'
                        : 'Hãy mở trang YouTube Studio của các kênh bạn muốn theo dõi để tự động kết nối.'
                    }</div>
                </div>
            `;
            storageInfo.textContent = '0 kênh đang có đơn';
        } else {
            visibleEntries.forEach(entry => {
                contentList.appendChild(buildTabCard(entry, channels, realtimeTasks));
            });
            closedWithTasks.forEach(([id, ch]) => {
                contentList.appendChild(buildClosedChannelCard(id, ch, realtimeTasks));
            });
            const activeCount = visibleEntries.length;
            const uniqueChannels = new Set([...visibleEntries.map(e => e.channelId), ...closedWithTasks.map(([id]) => id)]).size;
            storageInfo.textContent = `${activeCount} tab đang hoạt động / ${uniqueChannels} kênh`;
        }

        renderSyncInfo(lastSubmitTime, lastSubmitStatus, syncStatus, lastTaskFetch);
    }

    async function init() {
        const tabs = await new Promise((resolve) => {
            chrome.tabs.query({ url: '*://studio.youtube.com/*' }, (result) => {
                const list = (result || []).filter((tab) => {
                    const url = tab.url || '';
                    return (
                        typeof AuthLogoutUtils !== 'undefined' &&
                        AuthLogoutUtils.isStudioRealtimeAnalyticsUrl(url)
                    );
                });
                resolve(list);
            });
        });
        const openChannelIds = new Set();
        for (const tab of tabs) {
            const cid = channelIdFromStudioUrl(tab.url || '');
            if (cid) openChannelIds.add(cid);
        }

        const registered = await new Promise((resolve) => {
            chrome.runtime.sendMessage({ type: 'GET_OPEN_STUDIO_CHANNEL_IDS' }, (res) => {
                if (chrome.runtime.lastError || !res?.ok) {
                    resolve([]);
                    return;
                }
                resolve(res.channelIds || []);
            });
        });
        registered.forEach((id) => openChannelIds.add(id));

        chrome.runtime.sendMessage({ type: 'RECONCILE_STUDIO_TABS' }, () => {
            if (chrome.runtime.lastError) { /* ignore */ }
        });

        // Fetch đơn một lần khi popup mở (nếu có kênh và chưa fetch trong session này)
        if (!hasFetchedOnOpen && openChannelIds.size > 0) {
            hasFetchedOnOpen = true;
            chrome.runtime.sendMessage({ type: 'FETCH_REALTIME_TASKS_NOW' }, () => {
                if (chrome.runtime.lastError) { /* ignore */ }
            });
        }

        const tabEntries = await new Promise((resolve) => {
            chrome.runtime.sendMessage({ type: 'GET_STUDIO_TAB_ENTRIES' }, (res) => {
                if (chrome.runtime.lastError || !res?.ok) { resolve([]); return; }
                resolve(res.entries || []);
            });
        });

        chrome.storage.local.get({
            channels: {},
            realtimeTasks: [],
            lastSubmitTime: null,
            lastSubmitStatus: null,
            lastTaskFetch: null,
            syncStatus: null,
        }, (result) => {
            const rawChannels = result.channels || {};
            const pruned = normalizeChannelsMap(rawChannels);
            for (const key of Object.keys(pruned)) {
                if (!key.startsWith('UC')) continue;
                if (!pruned[key].lastActive && !openChannelIds.has(key)) {
                    delete pruned[key];
                }
            }
            if (JSON.stringify(pruned) !== JSON.stringify(rawChannels)) {
                chrome.storage.local.set({ channels: pruned });
            }

            renderContent(
                pruned,
                result.lastSubmitTime,
                result.lastSubmitStatus,
                openChannelIds,
                result.syncStatus,
                result.lastTaskFetch,
                result.realtimeTasks || [],
                tabEntries,
            );
        });
    }

    if (clearBtn) clearBtn.addEventListener('click', () => {
        if (confirm('Bạn có chắc chắn muốn xóa danh sách kênh và đơn hàng đang theo dõi?')) {
            chrome.storage.local.set({ 
                channels: {},
                realtimeTasks: [],
                lastSubmitTime: null,
                lastSubmitStatus: null,
                lastTaskFetch: null,
                syncStatus: null,
            }, () => {
                init();
            });
        }
    });

    const cycleTabsBtn = document.getElementById('cycleTabsBtn');

    async function cycleAndWakeupTabs() {
        if (!chrome.tabs) {
            alert("API chrome.tabs không khả dụng trong ngữ cảnh này!");
            return;
        }

        try {
            // Find all YouTube Studio tabs matching the pattern
            const tabs = await new Promise((resolve) => {
                chrome.tabs.query({ url: "*://studio.youtube.com/*" }, (result) => {
                    const list = (result || []).filter((tab) => {
                        const url = tab.url || '';
                        return (
                            typeof AuthLogoutUtils !== 'undefined' &&
                            AuthLogoutUtils.isStudioRealtimeAnalyticsUrl(url)
                        );
                    });
                    resolve(list);
                });
            });

            if (tabs.length === 0) {
                alert("Không tìm thấy tab YouTube Studio nào đang mở để kích hoạt!");
                return;
            }

            cycleTabsBtn.disabled = true;
            const originalText = cycleTabsBtn.innerHTML;

            for (let i = 0; i < tabs.length; i++) {
                const tab = tabs[i];
                cycleTabsBtn.innerHTML = `⏳ Kích hoạt (${i + 1}/${tabs.length})...`;

                // 1. Focus the browser window containing the tab
                if (tab.windowId) {
                    await new Promise((resolve) => {
                        chrome.windows.update(tab.windowId, { focused: true }, () => resolve());
                    });
                }

                // 2. Select/Activate the tab to wake it up
                await new Promise((resolve) => {
                    chrome.tabs.update(tab.id, { active: true }, () => resolve());
                });

                // 3. Force reload to restart network interception and capture fresh views
                await new Promise((resolve) => {
                    chrome.tabs.reload(tab.id, {}, () => resolve());
                });

                // 4. Wait 4 seconds for the page to load and trigger the API call
                await new Promise((resolve) => setTimeout(resolve, 4000));
            }

            cycleTabsBtn.disabled = false;
            cycleTabsBtn.innerHTML = originalText;
            chrome.runtime.sendMessage({ type: 'FETCH_REALTIME_TASKS_NOW' }, () => {
                if (chrome.runtime.lastError) { /* ignore */ }
            });
            scheduleInit();
            alert(`🎉 Đã kích hoạt và tải lại thành công ${tabs.length} tab YouTube Studio!`);
        } catch (err) {
            console.error("[YT Dashboard] Error cycling tabs:", err);
            cycleTabsBtn.disabled = false;
            cycleTabsBtn.innerHTML = `🔄 Kích Hoạt & Tải Lại Tab`;
            alert("Có lỗi xảy ra khi kích hoạt các tab: " + err.message);
        }
    }

    if (cycleTabsBtn) {
        cycleTabsBtn.addEventListener('click', cycleAndWakeupTabs);
    }

    // Initialize Auto-Cycle Toggle Switch state
    const autoCycleToggle = document.getElementById('autoCycleToggle');
    chrome.storage.local.get({ autoCycleEnabled: false }, (result) => {
        if (autoCycleToggle) {
            autoCycleToggle.checked = !!result.autoCycleEnabled;
        }
    });

    if (autoCycleToggle) {
        autoCycleToggle.addEventListener('change', () => {
            chrome.storage.local.set({ autoCycleEnabled: autoCycleToggle.checked });
        });
    }

    let initDebounceTimer = null;
    let hasFetchedOnOpen = false;
    function scheduleInit() {
        if (initDebounceTimer) clearTimeout(initDebounceTimer);
        initDebounceTimer = setTimeout(() => {
            initDebounceTimer = null;
            init();
        }, 400);
    }

    // Initial render
    init();

    // Fallback refresh when panel stays open (storage listener covers most updates)
    setInterval(init, 15000);

    chrome.storage.onChanged.addListener((changes, namespace) => {
        if (namespace === 'local') {
            scheduleInit();
        }
    });
});

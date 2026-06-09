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

    function displayChannelName(channel) {
        const id = channel.channelId || '';
        const name = (channel.channelName || '').trim();
        if (name && name !== id) return { title: name, subtitle: `ID: ${id}` };
        return { title: id, subtitle: 'Chưa lấy được tên kênh từ Studio' };
    }

    function channelIdFromStudioUrl(url) {
        if (typeof AuthLogoutUtils !== 'undefined') {
            if (!AuthLogoutUtils.isStudioRealtimeAnalyticsUrl(url)) return null;
            return AuthLogoutUtils.extractChannelIdFromStudioUrl(url);
        }
        const m = String(url || '').match(/studio\.youtube\.com\/channel\/([^/?#]+)/i);
        return m ? m[1] : null;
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

    function renderContent(channels, lastSubmitTime, lastSubmitStatus, openChannelIds, syncStatus, lastTaskFetch) {
        const openSet = openChannelIds instanceof Set ? openChannelIds : new Set(openChannelIds || []);
        // --- 1. Render Channels Tab ---
        contentList.innerHTML = '';
        const channelIds = Object.keys(channels);

        if (channelIds.length === 0) {
            contentList.innerHTML = `
                <div class="empty-state">
                    <div class="empty-icon">📡</div>
                    <div class="empty-text">Chưa kết nối kênh nào</div>
                    <div class="empty-sub">Hãy mở trang YouTube Studio của các kênh bạn muốn theo dõi để tự động kết nối.</div>
                </div>
            `;
            storageInfo.textContent = '0 kênh đang theo dõi';
        } else {
            let activeCount = 0;
            channelIds.forEach(id => {
                const channel = channels[id];
                const lastActiveTime = channel.lastActive ? new Date(channel.lastActive) : null;
                const tabClosedAt = channel.studioTabClosedAt
                    ? new Date(channel.studioTabClosedAt)
                    : null;
                const hasOpenStudioTab = openSet.has(id);
                const isTabClosed =
                    !hasOpenStudioTab &&
                    tabClosedAt &&
                    (!lastActiveTime || tabClosedAt >= lastActiveTime);
                const isOnline = hasOpenStudioTab;
                const authLogoutAt = channel.authLogoutAt ? new Date(channel.authLogoutAt) : null;
                const isLoggedOut = authLogoutAt && (Date.now() - authLogoutAt < 86400000);
                
                if (isOnline) activeCount++;

                const card = document.createElement('div');
                card.className = 'channel-card';
                const activeTime = channel.lastActive ? timeAgo(channel.lastActive) : 'Chưa có';
                const display = displayChannelName(channel);

                if (isTabClosed) {
                    card.style.opacity = '0.75';
                    card.style.borderColor = 'rgba(255, 193, 7, 0.35)';
                    card.innerHTML = `
                        <div>
                            <div class="channel-name" style="color: #ffc107;">${display.title}</div>
                            <div class="channel-id">${display.subtitle}</div>
                        </div>
                        <div style="text-align: right;">
                            <div class="status-badge" style="background: rgba(255, 193, 7, 0.12); color: #ffc107;">
                                <span style="width:6px; height:6px; background-color: #ffc107; border-radius: 50%; display: inline-block;"></span> Tab Studio đã đóng
                            </div>
                            <div style="font-size: 9px; color: #a08030; margin-top: 4px;">Đóng tab: ${timeAgo(channel.studioTabClosedAt)}</div>
                        </div>
                    `;
                } else if (isLoggedOut && !isOnline) {
                    card.style.opacity = '0.7';
                    card.style.borderColor = 'rgba(255, 120, 80, 0.35)';
                    card.innerHTML = `
                        <div>
                            <div class="channel-name" style="color: #f0a080;">${display.title}</div>
                            <div class="channel-id">${display.subtitle}</div>
                        </div>
                        <div style="text-align: right;">
                            <div class="status-badge" style="background: rgba(255, 120, 80, 0.15); color: #f0a080;">
                                <span style="width:6px; height:6px; background-color: #f0a080; border-radius: 50%; display: inline-block;"></span> Đã logout Gmail
                            </div>
                            <div style="font-size: 9px; color: #a06050; margin-top: 4px;">${timeAgo(channel.authLogoutAt)}</div>
                        </div>
                    `;
                } else if (!hasOpenStudioTab) {
                    card.style.opacity = '0.55';
                    card.style.filter = 'grayscale(60%)';
                    card.style.borderColor = '#222';
                    card.style.background = 'rgba(255,255,255,0.01)';
                    card.style.boxShadow = 'none';
                    card.innerHTML = `
                        <div>
                            <div class="channel-name" style="color: #888;">${display.title}</div>
                            <div class="channel-id">${display.subtitle}</div>
                        </div>
                        <div style="text-align: right;">
                            <div class="status-badge" style="background: rgba(255, 255, 255, 0.05); color: #888;">
                                <span style="width:6px; height:6px; background-color: #888; border-radius: 50%; display: inline-block;"></span> Ngoại tuyến
                            </div>
                            <div style="font-size: 9px; color: #555; margin-top: 4px;">Không có tab Studio — cập nhật: ${activeTime}</div>
                        </div>
                    `;
                } else if (isOnline) {
                    card.innerHTML = `
                        <div>
                            <div class="channel-name">${display.title}</div>
                            <div class="channel-id">${display.subtitle}</div>
                        </div>
                        <div style="text-align: right;">
                            <div class="status-badge">
                                <span class="pulse-dot" style="width:6px; height:6px; box-shadow:0 0 6px var(--accent-green);"></span> Đang hoạt động
                            </div>
                            <div style="font-size: 9px; color: var(--text-muted); margin-top: 4px;">Cập nhật: ${activeTime}</div>
                        </div>
                    `;
                } else {
                    card.style.opacity = '0.55';
                    card.style.filter = 'grayscale(60%)';
                    card.style.borderColor = '#222';
                    card.style.background = 'rgba(255,255,255,0.01)';
                    card.style.boxShadow = 'none';
                    card.innerHTML = `
                        <div>
                            <div class="channel-name" style="color: #888;">${display.title}</div>
                            <div class="channel-id">${display.subtitle}</div>
                        </div>
                        <div style="text-align: right;">
                            <div class="status-badge" style="background: rgba(255, 255, 255, 0.05); color: #888;">
                                <span style="width:6px; height:6px; background-color: #888; border-radius: 50%; display: inline-block;"></span> Ngoại tuyến
                            </div>
                            <div style="font-size: 9px; color: #555; margin-top: 4px;">Cập nhật: ${activeTime}</div>
                        </div>
                    `;
                }
                contentList.appendChild(card);
            });
            storageInfo.textContent = `${activeCount} đang hoạt động / ${channelIds.length} tổng số`;
        }

        renderSyncInfo(lastSubmitTime, lastSubmitStatus, syncStatus, lastTaskFetch);
    }

    async function init() {
        const tabs = await new Promise((resolve) => {
            chrome.tabs.query(
                { url: '*://studio.youtube.com/channel/*' },
                (result) => resolve(result || []),
            );
        });
        const openChannelIds = new Set();
        for (const tab of tabs) {
            const cid = channelIdFromStudioUrl(tab.url || '');
            if (cid) openChannelIds.add(cid);
        }

        chrome.runtime.sendMessage({ type: 'RECONCILE_STUDIO_TABS' }, () => {
            if (chrome.runtime.lastError) { /* ignore */ }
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
            const channels = normalizeChannelsMap(rawChannels);
            const rawKeySig = Object.keys(rawChannels).sort().join('|');
            const normKeySig = Object.keys(channels).sort().join('|');
            if (rawKeySig !== normKeySig) {
                chrome.storage.local.set({ channels });
            }
            renderContent(
                channels,
                result.lastSubmitTime,
                result.lastSubmitStatus,
                openChannelIds,
                result.syncStatus,
                result.lastTaskFetch,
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
                chrome.tabs.query({ url: "*://studio.youtube.com/channel/*" }, (result) => {
                    resolve(result || []);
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

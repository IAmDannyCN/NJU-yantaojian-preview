// ==UserScript==
// @name         NJU-yantaojian-preview
// @namespace    http://tampermonkey.net/
// @version      1.0
// @description  NJU 图书馆研讨间空闲时间预览
// @author       You
// @match        *://ytj.nju.edu.cn/student/studentIndex*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function() {
    'use strict';

    const BASE_URL = 'https://ytj.nju.edu.cn';

    function getTodayString() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function getAuthToken() {
        const token = localStorage.getItem('accessToken');
        if (token) return token;
        alert("未找到 accessToken，请确认是否已登录");
        return '';
    }

    async function requestApi(endpoint, params = {}) {
        const url = new URL(BASE_URL + endpoint);
        params._ = Date.now();
        Object.keys(params).forEach(key => url.searchParams.append(key, params[key]));

        const token = getAuthToken();
        if (!token) throw new Error("缺少 Token");

        const response = await fetch(url, {
            method: 'GET',
            headers: {
                'authorization': token,
                'web-token': token,
                'Content-Type': 'application/json;charset=UTF-8'
            }
        });

        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
    }

    function formatScheduleData(rawRoomSchedules, targetDate) {
        const currentTime = Date.now();

        // 1. 生成固定的 84 个时间槽 (08:00 - 21:50)，保证所有房间格子对齐
        const baseGrid = [];
        for (let h = 8; h <= 21; h++) {
            for (let m = 0; m < 60; m+=10) {
                const timeLabel = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
                // 兼容不同浏览器的时间解析：将 YYYY-MM-DD 转换为 YYYY/MM/DD
                const dateStr = `${targetDate.replace(/-/g, '/')} ${timeLabel}:00`;
                const timestamp = new Date(dateStr).getTime();
                baseGrid.push({ timeLabel, timestamp });
            }
        }

        return rawRoomSchedules.map(room => {
            // 2. 将 API 返回的不定长切片映射到字典中，方便查找
            const sliceMap = {};
            if (room.rawData && Array.isArray(room.rawData.dateTimeSlicesList)) {
                room.rawData.dateTimeSlicesList.forEach((hourBlock) => {
                    if (Array.isArray(hourBlock)) {
                        hourBlock.forEach((slice) => {
                            const dateObj = new Date(slice.startTime);
                            const hh = String(dateObj.getHours()).padStart(2, '0');
                            const mm = String(dateObj.getMinutes()).padStart(2, '0');
                            sliceMap[`${hh}:${mm}`] = slice;
                        });
                    }
                });
            }

            // 3. 提取房间营业时间，如果没提供就默认 08:00 - 22:00
            const rStart = (room.rawData && room.rawData.startTime) ? room.rawData.startTime : "08:00";
            const rEnd = (room.rawData && room.rawData.endTime) ? room.rawData.endTime : "22:00";

            // 4. 将提取的数据填充到绝对时间轴上
            const standardSlots = baseGrid.map(gridItem => {
                let mappedStatus = -1;
                const slice = sliceMap[gridItem.timeLabel];

                // 判断当前网格是否在营业时间以外
                const isClosed = gridItem.timeLabel < rStart || gridItem.timeLabel >= rEnd;

                if (isClosed) {
                    mappedStatus = -2; // 状态 -2：闭馆/未开放
                } else if (slice) {
                    // 在营业时间内，且 API 返回了数据
                    if (slice.startTime < currentTime) {
                        mappedStatus = -1; // -1: 已过期
                    } else if (slice.reservationStatus === 0) {
                        mappedStatus = 0;  // 0: 空闲可用
                    } else {
                        mappedStatus = 1;  // 1: 已被占用
                    }
                } else {
                    // 在营业时间内，但 API 异常缺失数据片的兜底处理
                    mappedStatus = gridItem.timestamp < currentTime ? -1 : 1;
                }

                return {
                    timeLabel: gridItem.timeLabel,
                    timestamp: gridItem.timestamp,
                    status: mappedStatus
                };
            });

            return { roomId: room.roomId, roomName: room.roomName, slots: standardSlots };
        });
    }

    // === UI 渲染 ===
    function renderTimelineUI(uiReadyData, targetDate, titleText) {
        const existingPanel = document.getElementById('nju-room-board-modal');
        if (existingPanel) existingPanel.remove();

        const modal = document.createElement('div');
        modal.id = 'nju-room-board-modal';
        modal.style.cssText = `
            position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
            background: rgba(0,0,0,0.5); z-index: 999999;
            display: flex; justify-content: center; align-items: center;
        `;

        // 配色定义
        const colorClosed = '#e4e7ed';   // 浅灰色 (未开放)
        const colorExpired = '#909399';  // 深灰色 (已过期)
        const colorOccupied = '#f2f6fc'; // 极浅灰 (已被预约)
        const colorFree = '#8cc5ff';     // 湖蓝色 (空闲可用)
        const borderHour = '#5c5e62';    // 小时加粗分割线
        const tableBorder = '#003366';   // 深蓝色表格外边框

        let html = `
            <div style="background: #fff; width: 95%; max-width: 1400px; height: 90vh; border-radius: 8px; display: flex; flex-direction: column; box-shadow: 0 4px 20px rgba(0,0,0,0.2); overflow: hidden;">
                <div style="padding: 15px 20px; border-bottom: 1px solid #ebeef5; display: flex; justify-content: space-between; align-items: center; background: #f8f9fa;">
                    <h2 style="margin: 0; font-size: 18px; color: #303133; font-weight: bold;">${titleText} (${targetDate})</h2>
                    <div style="display: flex; align-items: center; font-size: 13px; color: #606266;">
                        <span style="display:inline-block; width:14px; height:14px; background:${colorClosed}; border:1px solid #dcdfe6; margin: 0 5px 0 15px;"></span> 未开放
                        <span style="display:inline-block; width:14px; height:14px; background:${colorExpired}; border:1px solid #c0c4cc; margin: 0 5px 0 15px;"></span> 已过期
                        <span style="display:inline-block; width:14px; height:14px; background:${colorFree}; border:1px solid ${colorFree}; margin: 0 5px 0 15px;"></span> 空闲可用
                        <span style="display:inline-block; width:14px; height:14px; background:${colorOccupied}; border:1px solid #ebeef5; margin: 0 5px 0 15px;"></span> 已被预约
                        <button id="nju-board-close" style="margin-left: 20px; padding: 6px 15px; background: #f56c6c; color: #fff; border: none; border-radius: 4px; cursor: pointer; transition: opacity 0.2s;" onmouseover="this.style.opacity='0.8'" onmouseout="this.style.opacity='1'">关闭</button>
                    </div>
                </div>
                <div style="flex: 1; overflow: auto; padding: 15px;">
                    <table style="border-collapse: collapse; width: 100%; min-width: 1000px; text-align: center; font-size: 12px; border: 2px solid ${tableBorder}; box-shadow: 0 0 0 1px ${tableBorder};">
                        <thead style="position: sticky; top: 0; z-index: 10;">
                            <tr>
                                <th style="padding: 10px; background: #fff; border: 1px solid #ebeef5; border-bottom: 2px solid ${tableBorder}; min-width: 100px; position: sticky; left: 0; z-index: 11;">房间名</th>
        `;

        for (let hour = 8; hour <= 21; hour++) {
            const hourLabel = hour.toString().padStart(2, '0') + ':00';
            html += `<th colspan="6" style="padding: 8px 0; background: #fdfdfd; border: 1px solid #ebeef5; border-bottom: 2px solid ${tableBorder}; border-left: 2px solid ${borderHour};">${hourLabel}</th>`;
        }
        html += `</tr></thead><tbody>`;

        uiReadyData.forEach(room => {
            html += `<tr>
                <td style="padding: 8px; background: #fff; border: 1px solid #ebeef5; font-weight: bold; color: #303133; position: sticky; left: 0; z-index: 9;">${room.roomName}</td>`;
            room.slots.forEach((slot, index) => {

                // 根据状态赋值背景色
                let bgColor;
                if (slot.status === -2) bgColor = colorClosed;
                else if (slot.status === -1) bgColor = colorExpired;
                else if (slot.status === 0) bgColor = colorFree;
                else bgColor = colorOccupied;

                let borderColor = slot.status === 0 ? colorFree : '#ebeef5';
                let leftBorder = index % 6 === 0 ? `2px solid ${borderHour}` : `1px solid ${borderColor}`;

                html += `<td title="【${room.roomName}】 ${slot.timeLabel}" style="width: 1.1%; height: 26px; background: ${bgColor}; border-top: 1px solid ${borderColor}; border-bottom: 1px solid ${borderColor}; border-right: 1px solid ${borderColor}; border-left: ${leftBorder}; cursor: pointer; transition: filter 0.2s;" onmouseover="this.style.filter='brightness(0.85)'" onmouseout="this.style.filter='none'"></td>`;
            });
            html += `</tr>`;
        });

        html += `</tbody></table></div></div>`;
        modal.innerHTML = html;
        document.body.appendChild(modal);

        document.getElementById('nju-board-close').onclick = () => modal.remove();
    }

    // === 并发查询 ===
    async function startQueryProcess(queryMode, btnElement) {
        let TARGET_DATE = getTodayString();
        const dateInput = document.querySelector('input[placeholder="选择日期"]');

        if (dateInput && dateInput.value) {
            TARGET_DATE = dateInput.value;
        } else {
            const selectedItems = document.querySelectorAll('.el-select-dropdown__item.selected span');
            for(let item of selectedItems) {
                if(item.innerText.includes('-')) {
                    TARGET_DATE = item.innerText;
                    break;
                }
            }
        }

        const originalText = btnElement.innerText;
        btnElement.innerText = '获取数据...';
        btnElement.disabled = true;

        try {
            let allRooms = [];

            if (queryMode === 'QUIET') {
                const roomNames = ["研A201", "研A202", "研A203", "研A204", "研A205", "研A301", "研A302", "研A303", "研A304", "研A305"];
                for (let i = 0; i < 10; i++) {
                    allRooms.push({ id: i + 1, name: roomNames[i] });
                }
            } else {
                const roomListRes = await requestApi('/api/studyroom/v1/room/mRooms', { roomType: '', date: TARGET_DATE });
                let rooms = Array.isArray(roomListRes.data) ? roomListRes.data : (Array.isArray(roomListRes) ? roomListRes : []);
                rooms.forEach(c => {
                    if (c.rooms && Array.isArray(c.rooms)) {
                        allRooms.push(...c.rooms);
                    } else if (c.id) {
                        allRooms.push(c);
                    }
                });
            }

            if (allRooms.length === 0) {
                alert("没有找到研讨间数据");
                return;
            }

            const allRoomSchedules = [];
            let completedCount = 0;
            const batchSize = 10;

            for (let i = 0; i < allRooms.length; i += batchSize) {
                const batch = allRooms.slice(i, i + batchSize);

                const batchPromises = batch.map(async (room) => {
                    const schedule = await requestApi('/api/studyroom/v1/room/reservation', { roomId: room.id, date: TARGET_DATE });
                    completedCount++;
                    btnElement.innerText = `加载(${completedCount}/${allRooms.length})`;
                    return { roomId: room.id, roomName: room.name, rawData: schedule.data || schedule };
                });

                const batchResults = await Promise.all(batchPromises);
                allRoomSchedules.push(...batchResults);

                if (i + batchSize < allRooms.length) {
                    await new Promise(res => setTimeout(res, 50));
                }
            }

            btnElement.innerText = '绘制图表中...';
            const uiReadyData = formatScheduleData(allRoomSchedules, TARGET_DATE);

            const titleText = queryMode === 'ALL' ? '研讨间全量空闲图' : '隔音研讨间空闲图 (二楼A区/三楼A区)';
            renderTimelineUI(uiReadyData, TARGET_DATE, titleText);

        } catch (error) {
            alert("查询失败");
        } finally {
            btnElement.innerText = originalText;
            btnElement.disabled = false;
        }
    }

    function injectNativeStyleButtons() {
        const searchContainer = document.querySelector('.search');
        if (!searchContainer) return false;

        if (document.getElementById('nju-btn-all')) return true;

        const btnAll = document.createElement('button');
        btnAll.id = 'nju-btn-all';
        btnAll.className = 'el-button el-button--primary el-button--mini';
        btnAll.style.marginLeft = '20px';
        btnAll.innerHTML = `<span>全量空闲图</span>`;
        btnAll.onclick = function() { startQueryProcess('ALL', this); };

        const btnQuiet = document.createElement('button');
        btnQuiet.id = 'nju-btn-quiet';
        btnQuiet.className = 'el-button el-button--success el-button--mini';
        btnQuiet.style.marginLeft = '10px';
        btnQuiet.innerHTML = `<span>隔音研讨间空闲图</span>`;
        btnQuiet.onclick = function() { startQueryProcess('QUIET', this); };

        searchContainer.appendChild(btnAll);
        searchContainer.appendChild(btnQuiet);

        return true;
    }

    // === 保活 ===
    const observer = new MutationObserver((mutations, obs) => {
        if (injectNativeStyleButtons()) {}
    });

    observer.observe(document.body, { childList: true, subtree: true });

    setInterval(() => {
        const searchContainer = document.querySelector('.search');
        if (searchContainer && !document.getElementById('nju-btn-all')) {
            injectNativeStyleButtons();
        }
    }, 1500);

})();

/**
 * Best Seat Finder - Content Script
 *
 * This script runs on the ticketing website itself. It does not create any UI.
 * It waits for commands from the popup (popup.js) to perform its analysis
 * and manipulate the DOM to highlight seats.
 * Includes enhanced detection for unsupported canvas-based seat maps and
 * refined scoring logic to focus on the central viewing area.
 * Version 3.0 uses network request interception for canvas-based sites like BookMyShow.
 */
class BestSeatFinder {
    constructor() {
        this.DEBUG = false;
        this.platform = null;
        this.grid = [];
        this.totalRows = 0;
        this.totalCols = 0;
        this.topSeats = [];

        this.prefs = {
            topN: 5,
            idealRowRatio: 0.6,
            rowWeight: 2,
            colWeight: 1,
            aisleWeight: 0.2,
            sectionPreference: { 'orchestra': 10, 'mezzanine': 5, 'balcony': 0, 'default': 0 },
            excludeFirstRows: 4,
            excludeLastRows: 0,
            excludeSideCols: 3,
        };

        this.platformConfig = {
            Ticketmaster: {
                seatSelector: ".seat.available, .seat.selectable",
                labelSelector: ".seat-label, [data-seat-label]",
                sectionSelector: ".section-header-title, .section, .tier"
            },
            BookMyShow: {
                seatSelector: ".seat.available, .seat-enabled",
                labelSelector: ".seat-number, [data-seat-number]",
                sectionSelector: ".section-container"
            },
            Eventbrite: {
                seatSelector: "[data-status='available']",
                labelSelector: "[data-seat-info]",
                sectionSelector: null
            },
            TicketNew: {
                seatSelector: "span.available[aria-label*='seat']",
                labelSelector: "label",
                sectionSelector: null
            },
            Generic: {
                seatSelector: ".seat:not(.unavailable):not(.disabled):not([style*='display: none']), #available-seat, .available-seat, [class*='seat-available']",
                labelSelector: null,
                sectionSelector: null
            }
        };
    }

    log(message, ...args) {
        if (this.DEBUG) console.log(`[BestSeatFinder] ${message}`, ...args);
    }

    updateStatus(message, isError = false) {
        chrome.runtime.sendMessage({ status: message, isError });
    }

    detectPlatform() {
        this.log('Detecting platform...');
        for (const [name, config] of Object.entries(this.platformConfig)) {
            if (document.querySelector(config.seatSelector)) {
                this.log(`Detected platform: ${name}`);
                this.platform = { name, ...config };
                return;
            }
        }
        this.platform = null;
    }

    computeSeatScore(row, col, section) {
        const { idealRowRatio, rowWeight, colWeight, aisleWeight, sectionPreference, excludeFirstRows, excludeLastRows, excludeSideCols } = this.prefs;
        if (row < excludeFirstRows || row >= this.totalRows - excludeLastRows) return -Infinity;
        if (col < excludeSideCols || col >= this.totalCols - excludeSideCols) return -Infinity;
        const idealRow = Math.round(idealRowRatio * this.totalRows);
        const centerCol = Math.floor(this.totalCols / 2);
        const isAisle = col === 0 || col === this.totalCols - 1;
        const aisleBonus = isAisle ? aisleWeight : 0;
        const sectionName = section.toLowerCase();
        const sectionScore = Object.keys(sectionPreference).find(key => sectionName.includes(key))
            ? sectionPreference[Object.keys(sectionPreference).find(key => sectionName.includes(key))]
            : sectionPreference.default;
        const score = -(Math.abs(row - idealRow) * rowWeight + Math.abs(col - centerCol) * colWeight) + aisleBonus + sectionScore;
        this.log(`Score for Row:${row + 1}, Col:${col + 1}, Section:${section || 'n/a'} = ${score.toFixed(2)}`);
        return score;
    }

    buildGrid(seatElements) {
        this.log('Building seat grid...');
        const TOLERANCE = 10;
        const rowMap = new Map();
        const colMap = new Map();
        const grid = [];
        const uniqueTops = [...new Set(seatElements.map(s => Math.round(s.getBoundingClientRect().top / TOLERANCE) * TOLERANCE))].sort((a, b) => a - b);
        const uniqueLefts = [...new Set(seatElements.map(s => Math.round(s.getBoundingClientRect().left / TOLERANCE) * TOLERANCE))].sort((a, b) => a - b);
        uniqueTops.forEach((top, index) => rowMap.set(top, index));
        uniqueLefts.forEach((left, index) => colMap.set(left, index));
        seatElements.forEach(seat => {
            const top = Math.round(seat.getBoundingClientRect().top / TOLERANCE) * TOLERANCE;
            const left = Math.round(seat.getBoundingClientRect().left / TOLERANCE) * TOLERANCE;
            if (rowMap.has(top) && colMap.has(left)) {
                grid.push({ seat, row: rowMap.get(top), col: colMap.get(left) });
            }
        });
        this.grid = grid;
        this.totalRows = uniqueTops.length;
        this.totalCols = uniqueLefts.length;
        this.log(`Grid built: ${this.totalRows} rows, ${this.totalCols} cols.`);
    }

    injectFetchInterceptor() {
        this.log('Injecting fetch/XHR interceptor script.');
        if (document.getElementById('bsf-interceptor')) return;
        const script = document.createElement('script');
        script.id = 'bsf-interceptor';
        script.src = chrome.runtime.getURL('interceptor.js');
        (document.head || document.documentElement).appendChild(script);
    }

    async handleBookMyShowCanvas() {
        this.log('Handling BookMyShow canvas layout...');
        this.updateStatus('Detecting BookMyShow canvas seat layout...');

        return new Promise(resolve => {
            const dataListener = (event) => {
                this.log('bsf_data_captured event received.');
                const seatLayoutData = window.bestSeatFinderData;
                if (!seatLayoutData) {
                    this.updateStatus('No seat layout data received from BMS.', true);
                    return resolve(false);
                }

                let availableSeats = [];
                if (seatLayoutData.arrSeatLayout) {
                    availableSeats = seatLayoutData.arrSeatLayout.filter(s => s.SeatStatus === 'A' && s.X !== undefined && s.Y !== undefined);
                } else if (seatLayoutData.data && seatLayoutData.data.arrSeatLayout) {
                    availableSeats = seatLayoutData.data.arrSeatLayout.filter(s => s.SeatStatus === 'A' && s.X !== undefined && s.Y !== undefined);
                } else {
                    this.updateStatus('Invalid BMS seat layout data format.', true);
                    return resolve(false);
                }

                if (availableSeats.length === 0) {
                    this.updateStatus('No available seats found in BMS data.', true);
                    return resolve(false);
                }

                this.grid = availableSeats.map(seatData => {
                    const row = parseInt(seatData.GridRowId || seatData.rowId || seatData.row || 0, 10);
                    const col = parseInt(seatData.GridSeatNum || seatData.seatNum || seatData.seat || 0, 10);
                    const x = parseFloat(seatData.X);
                    const y = parseFloat(seatData.Y);
                    return {
                        seat: seatData,
                        row: isNaN(row) ? 0 : row,
                        col: isNaN(col) ? 0 : col,
                        x: isNaN(x) ? 0 : x,
                        y: isNaN(y) ? 0 : y
                    };
                });

                this.totalRows = Math.max(...this.grid.map(s => s.row), 0) + 1;
                this.totalCols = Math.max(...this.grid.map(s => s.col), 0) + 1;

                if (this.totalRows === 0 || this.totalCols === 0) {
                    this.updateStatus('Invalid grid layout from BMS data.', true);
                    return resolve(false);
                }

                this.log(`Parsed ${availableSeats.length} available seats from BMS data. Rows: ${this.totalRows}, Cols: ${this.totalCols}`);
                this.updateStatus(`Found ${availableSeats.length} available seats in BMS canvas.`);
                resolve(true);
            };

            window.addEventListener('bsf_data_captured', dataListener, { once: true });

            setTimeout(() => {
                window.removeEventListener('bsf_data_captured', dataListener);
                if (this.grid.length === 0) {
                    this.updateStatus('Timed out waiting for BMS seat data.', true);
                    resolve(false);
                }
            }, 10000);
        });
    }

    applyHeatmapAndRank() {
        this.log('Applying heatmap and ranking seats...');
        let scores = [];
        this.grid.forEach(({ seat, row, col }) => {
            const isCanvas = window.location.hostname.includes('bookmyshow');
            const section = isCanvas ? 'main' : (this.platform?.sectionSelector ? seat.closest?.(this.platform.sectionSelector)?.innerText.trim() || 'main' : 'main');
            const score = this.computeSeatScore(row, col, section);
            if (score > -Infinity) {
                scores.push({ seat, score, row, col });
            }
        });

        if (scores.length === 0) {
            this.log('No scorable seats found in the prime viewing area.');
            this.updateStatus('No scorable seats found in the prime viewing area.', true);
            return;
        }

        const minScore = Math.min(...scores.map(s => s.score));
        const maxScore = Math.max(...scores.map(s => s.score));
        scores.forEach(({ seat, score }) => {
            const normalizedScore = (maxScore - minScore) > 0 ? (score - minScore) / (maxScore - minScore) : 1;
            const hue = normalizedScore * 120;
            const color = `hsl(${hue}, 80%, 50%)`;
            seat.bsfData = seat.bsfData || {};
            seat.bsfData.bsfColor = color;
            seat.bsfData.bsfScore = score.toFixed(2);
        });
        scores.sort((a, b) => b.score - a.score);
        this.topSeats = scores.slice(0, this.prefs.topN);
    }

    highlightTopSeats() {
        if (!this.topSeats || this.topSeats.length === 0) {
            this.updateStatus('No seats found in prime area.', true);
            return;
        }

        if (document.querySelector('#bsf-dummy-container') || window.location.hostname.includes('bookmyshow')) {
            this.createCanvasOverlay();
            return;
        }

        this.log(`Highlighting top ${this.topSeats.length} seats.`);
        this.topSeats.forEach((seatInfo, index) => {
            const { seat } = seatInfo;
            seat.style = seat.style || {};
            seat.style.outline = `s solid ${seat.bsfData?.bsfColor || 'hsl(120, 80%, 50%)'}`;
            seat.style.outlineOffset = "-3px";
            seat.style.position = "relative";
            seat.dataset.bsfOriginalStyle = seat.style.cssText;
            const rank = index + 1;
            const rankLabel = document.createElement('div');
            rankLabel.className = 'bsf-rank-label';
            rankLabel.textContent = `#${rank}`;
            if (rank === 1) {
                seat.style.boxShadow = "0 0 15px 5px gold, 0 0 5px 2px gold inset";
                seat.style.transform = "scale(1.2)";
                seat.style.zIndex = "10001";
                rankLabel.style.cssText = `position: absolute; top: -22px; left: 50%; transform: translateX(-50%); background-color: gold; color: black; padding: 2px 6px; border-radius: 4px; font-size: 14px; font-weight: bold;`;
                seat.scrollIntoView({ behavior: 'smooth', block: 'center' });
            } else {
                seat.style.boxShadow = `0 0 12px 3px #0ea5e9`;
                seat.style.zIndex = "10000";
                rankLabel.style.cssText = `position: absolute; top: -20px; left: 50%; transform: translateX(-50%); background-color: #0ea5e9; color: white; padding: 1px 5px; border-radius: 4px; font-size: 12px; font-weight: bold;`;
            }
            seat.appendChild(rankLabel);
        });
    }

    createCanvasOverlay() {
        this.log('Creating visual overlay for canvas.');
        const canvas = document.querySelector('canvas');
        if (!canvas) {
            this.updateStatus('No canvas found for BMS visualization.', true);
            return;
        }

        const rect = canvas.getBoundingClientRect();
        const overlay = document.createElement('div');
        overlay.id = 'bsf-canvas-overlay';
        overlay.style.cssText = `
            position: absolute;
            left: ${rect.left + window.scrollX}px;
            top: ${rect.top + window.scrollY}px;
            width: ${rect.width}px;
            height: ${rect.height}px;
            pointer-events: none;
            z-index: 9999;
        `;
        document.body.appendChild(overlay);

        const validSeats = this.grid.filter(s => !isNaN(s.x) && !isNaN(s.y));
        if (validSeats.length === 0) {
            this.updateStatus('No valid seat coordinates found for BMS visualization.', true);
            return;
        }

        const xValues = validSeats.map(s => s.x);
        const yValues = validSeats.map(s => s.y);
        const minX = Math.min(...xValues);
        const maxX = Math.max(...xValues);
        const minY = Math.min(...yValues);
        const maxY = Math.max(...yValues);
        const gridWidth = maxX - minX || 1; // Avoid division by zero
        const gridHeight = maxY - minY || 1;

        this.topSeats.forEach((seatInfo, index) => {
            const { seat } = seatInfo;
            if (isNaN(seat.x) || isNaN(seat.y)) return; // Skip invalid coordinates
            const relativeX = gridWidth > 0 ? (seat.x - minX) / gridWidth : 0.5;
            const relativeY = gridHeight > 0 ? (seat.y - minY) / gridHeight : 0.5;

            const marker = document.createElement('div');
            marker.className = 'bsf-rank-label';
            marker.textContent = `#${index + 1}`;
            const markerSize = index === 0 ? 24 : 20;
            marker.style.cssText = `
                position: absolute;
                left: ${relativeX * 100}%;
                top: ${relativeY * 100}%;
                transform: translate(-50%, -50%);
                width: ${markerSize}px;
                height: ${markerSize}px;
                border-radius: 50%;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 12px;
                font-weight: bold;
                color: ${index === 0 ? 'black' : 'white'};
                background-color: ${index === 0 ? 'gold' : '#0ea5e9'};
                box-shadow: 0 0 10px rgba(0,0,0,0.5);
            `;
            overlay.appendChild(marker);
        });
        this.updateStatus(`Found ${this.topSeats.length} best seats (visualized on BMS canvas).`);
    }

    clearHeatmap() {
        this.log('Clearing heatmap...');
        const styledSeats = document.querySelectorAll('[data-bsf-original-style]');
        styledSeats.forEach(seat => {
            seat.style.cssText = seat.dataset.bsfOriginalStyle.replace(/outline[^;]+;/g, '').replace(/box-shadow[^;]+;/g, '');
            seat.removeAttribute('data-bsf-original-style');
            seat.removeAttribute('data-bsf-score');
            seat.removeAttribute('data-bsf-color');
        });
        const rankLabels = document.querySelectorAll('.bsf-rank-label');
        rankLabels.forEach(label => label.remove());
        const dummyContainer = document.querySelector('#bsf-dummy-container');
        if (dummyContainer) dummyContainer.remove();
        const overlay = document.querySelector('#bsf-canvas-overlay');
        if (overlay) overlay.remove();
        const interceptor = document.getElementById('bsf-interceptor');
        if (interceptor) interceptor.remove();
        delete window.bestSeatFinderData;
        this.topSeats = [];
        this.grid = [];
        this.updateStatus('Cleared. Ready to run again.');
    }

    async run(prefs) {
        this.prefs = { ...this.prefs, ...prefs };
        this.clearHeatmap();

        const isBookMyShow = window.location.hostname.includes('bookmyshow');
        const canvas = document.querySelector('canvas');

        if (isBookMyShow && canvas) {
            this.injectFetchInterceptor();
            if (!await this.handleBookMyShowCanvas()) {
                return;
            }
        } else {
            this.detectPlatform();
            if (!this.platform) {
                this.updateStatus('Unsupported page or no seats found.', true);
                return;
            }
            const seatElements = Array.from(document.querySelectorAll(this.platform.seatSelector)).filter(seat => seat.offsetParent !== null);
            if (!seatElements.length) {
                this.updateStatus('No available seats found.', true);
                return;
            }
            this.updateStatus(`Found ${seatElements.length} seats...`);
            this.buildGrid(seatElements);
        }

        if (this.totalRows === 0 || this.totalCols === 0) {
            this.updateStatus('Could not determine grid layout.', true);
            return;
        }
        this.applyHeatmapAndRank();
        this.highlightTopSeats();
        if (!document.querySelector('#bsf-canvas-overlay')) {
            this.updateStatus(`Analysis complete. Showing top ${this.topSeats.length} seats.`);
        }
    }
}

if (!window.bestSeatFinderInstance) {
    window.bestSeatFinderInstance = new BestSeatFinder();

    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (request.command === 'run') {
            window.bestSeatFinderInstance.run(request.prefs);
            return true;
        } else if (request.command === 'clear') {
            window.bestSeatFinderInstance.clearHeatmap();
        }
    });
}
export class HUDManager {
    private speedValue: HTMLElement | null;
    private autopilotIndicator: HTMLElement | null;
    private viewLabel: HTMLElement | null;
    private speedNeedle: HTMLElement | null;
    private ticksContainer: HTMLElement | null;
    private modal: HTMLElement | null;
    private toggleBtn: HTMLElement | null;
    private closeBtn: HTMLElement | null;
    private indicatorLeft: HTMLElement | null;
    private indicatorRight: HTMLElement | null;
    private wrongWayAlert: HTMLElement | null;
    private gears: string[] = ['P', 'R', 'N', 'D'];

    constructor() {
        this.speedValue = document.getElementById('speed-value');
        this.autopilotIndicator = document.getElementById('autopilot-indicator');
        this.viewLabel = document.getElementById('view-label');
        this.speedNeedle = document.getElementById('speed-needle');
        this.ticksContainer = document.getElementById('gauge-ticks');
        this.modal = document.getElementById('controls-modal');
        this.toggleBtn = document.getElementById('controls-toggle');
        this.closeBtn = document.querySelector('.close-modal');
        this.indicatorLeft = document.getElementById('indicator-left');
        this.indicatorRight = document.getElementById('indicator-right');
        this.wrongWayAlert = document.getElementById('wrong-way-alert');

        this.init();
    }

    private init() {
        this.createTicks();
        this.setAutopilotActive(true);
        this.setupEventListeners();
    }

    private setupEventListeners() {
        if (this.toggleBtn && this.modal) {
            this.toggleBtn.onclick = () => {
                this.modal!.style.display = 'block';
            };
        }

        if (this.closeBtn && this.modal) {
            this.closeBtn.onclick = () => {
                this.modal!.style.display = 'none';
            };
        }

        window.onclick = (event) => {
            if (event.target === this.modal) {
                this.modal!.style.display = 'none';
            }
        };

        // ESC key to close
        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.modal) {
                this.modal.style.display = 'none';
            }
        });
    }

    private createTicks() {
        if (!this.ticksContainer) return;

        for (let i = 0; i <= 180; i += 5) {
            const angle = -150 + (i / 180) * 300;
            const isMajor = i % 20 === 0;
            const tick = document.createElementNS("http://www.w3.org/2000/svg", "line");

            const r1 = isMajor ? 82 : 86;
            const r2 = 90;

            const x1 = 100 + r1 * Math.cos((angle - 90) * Math.PI / 180);
            const y1 = 100 + r1 * Math.sin((angle - 90) * Math.PI / 180);
            const x2 = 100 + r2 * Math.cos((angle - 90) * Math.PI / 180);
            const y2 = 100 + r2 * Math.sin((angle - 90) * Math.PI / 180);

            tick.setAttribute("x1", x1.toString());
            tick.setAttribute("y1", y1.toString());
            tick.setAttribute("x2", x2.toString());
            tick.setAttribute("y2", y2.toString());
            tick.setAttribute("stroke", isMajor ? "white" : "rgba(255,255,255,0.4)");
            tick.setAttribute("stroke-width", isMajor ? "2" : "1");

            this.ticksContainer.appendChild(tick);

            if (isMajor) {
                const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
                const tr = 72;
                const tx = 100 + tr * Math.cos((angle - 90) * Math.PI / 180);
                const ty = 100 + tr * Math.sin((angle - 90) * Math.PI / 180);

                text.setAttribute("x", tx.toString());
                text.setAttribute("y", (ty + 3).toString());
                text.setAttribute("text-anchor", "middle");
                text.setAttribute("fill", "#888");
                text.setAttribute("font-size", "7");
                text.setAttribute("font-weight", "700");
                text.textContent = i.toString();
                this.ticksContainer.appendChild(text);
            }
        }
    }

    public updateSpeed(speed: number): void {
        const mphValue = Math.abs(speed * 2.23694);
        const mph = Math.round(mphValue);

        if (this.speedValue) {
            this.speedValue.textContent = mph.toString();
        }

        if (this.speedNeedle) {
            const angle = -150 + (Math.min(mphValue, 180) / 180) * 300;
            this.speedNeedle.style.setProperty('--needle-rot', `${angle}deg`);
        }
    }

    public updateGear(gear: 'P' | 'R' | 'N' | 'D'): void {
        this.gears.forEach(g => {
            const el = document.getElementById(`gear-${g}`);
            if (el) {
                if (g === gear) {
                    el.classList.add('active');
                } else {
                    el.classList.remove('active');
                }
            }
        });
    }

    public updateViewMode(mode: 'third' | 'first'): void {
        if (this.viewLabel) {
            this.viewLabel.textContent = mode === 'third' ? 'THIRD PERSON' : 'FIRST PERSON';
        }
    }

    public setAutopilotActive(active: boolean): void {
        if (this.autopilotIndicator) {
            if (active) {
                this.autopilotIndicator.classList.add('active');
            } else {
                this.autopilotIndicator.classList.remove('active');
            }
        }
    }

    public updateIndicators(state: { left: boolean, right: boolean }): void {
        if (this.indicatorLeft) {
            if (state.left) this.indicatorLeft.classList.add('active');
            else this.indicatorLeft.classList.remove('active');
        }
        if (this.indicatorRight) {
            if (state.right) this.indicatorRight.classList.add('active');
            else this.indicatorRight.classList.remove('active');
        }
    }

    public updateWrongWay(active: boolean): void {
        if (this.wrongWayAlert) {
            if (active) this.wrongWayAlert.classList.remove('hidden');
            else this.wrongWayAlert.classList.add('hidden');
        }
    }
}

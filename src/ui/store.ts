/** 应用状态与数据访问。页面通过 store 订阅变化。 */

import type { Borehole, BoxRecord, CellRecord, FractureRecord, LithoSegment, RqdInterval, SurveyRecord, StitchJob } from '../core/types';
import { db } from '../core/db';

export interface AppState {
  boreholes: Borehole[];
  currentId: string | null;
  boxes: BoxRecord[];
  cells: CellRecord[];
  fractures: FractureRecord[];
  litho: LithoSegment[];
  survey: SurveyRecord[];
  rqd: RqdInterval[];
  job: StitchJob | null;
  loading: boolean;
  route: string;
}

type Listener = (s: AppState) => void;

class Store {
  state: AppState = {
    boreholes: [],
    currentId: null,
    boxes: [],
    cells: [],
    fractures: [],
    litho: [],
    survey: [],
    rqd: [],
    job: null,
    loading: false,
    route: location.hash.slice(1) || 'holes',
  };
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn(this.state);
  }

  patch(p: Partial<AppState>) {
    this.state = { ...this.state, ...p };
    this.emit();
  }

  async init() {
    const boreholes = await db.listBoreholes();
    const currentId = localStorage.getItem('corelog.currentId') || boreholes[0]?.id || null;
    this.patch({ boreholes, currentId });
    if (currentId) await this.loadBorehole(currentId);
    window.addEventListener('hashchange', () => this.patch({ route: location.hash.slice(1) || 'holes' }));
  }

  async loadBorehole(id: string) {
    this.patch({ loading: true });
    const [boxes, cells, fractures, litho, survey, rqd, job] = await Promise.all([
      db.boxes(id),
      db.cells(id),
      db.fractures(id),
      db.litho(id),
      db.survey(id),
      db.rqd(id),
      db.job(id),
    ]);
    this.patch({ currentId: id, boxes, cells, fractures, litho, survey, rqd, job: job ?? null, loading: false });
    localStorage.setItem('corelog.currentId', id);
  }

  async reloadCurrent() {
    if (this.state.currentId) await this.loadBorehole(this.state.currentId);
  }

  async setCurrent(id: string) {
    if (id === this.state.currentId) return;
    await this.loadBorehole(id);
  }

  get current(): Borehole | undefined {
    return this.state.boreholes.find((b) => b.id === this.state.currentId);
  }

  async importBorehole(b: Borehole) {
    await db.saveBorehole(b);
    const boreholes = await db.listBoreholes();
    this.patch({ boreholes, currentId: b.id });
    await this.loadBorehole(b.id);
  }

  async removeBorehole(id: string) {
    await db.deleteBorehole(id);
    const boreholes = await db.listBoreholes();
    const currentId = this.state.currentId === id ? boreholes[0]?.id ?? null : this.state.currentId;
    this.patch({ boreholes, currentId });
    if (currentId) await this.loadBorehole(currentId);
    else this.patch({ boxes: [], cells: [], fractures: [], litho: [], survey: [], rqd: [], job: null });
  }
}

export const store = new Store();

/** 当前钻孔的测斜站 (转成 orientation 需要的格式) */
export function surveyStations(s: AppState) {
  return s.survey.map((r) => ({ depth: r.depth, dip: r.dip, azimuth: r.azimuth, topAzimuth: r.topAzimuth }));
}

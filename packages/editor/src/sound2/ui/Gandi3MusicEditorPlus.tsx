/*
 * SPDX-License-Identifier: MIT
 * GANDI3 MUSIC EDITOR PLUS — independent arrangement tab.
 * AUTHOR @FISHISHOUO / THANKS @Deepseek
 *
 * Mounts public/gandi3-music-editor-plus.js (window.__GMW__.UI.Workshop) and bridges it to
 * the model: projects live in Gandi JSON files, rendered WAV is uploaded as a
 * sound of the current target.
 */
import {useEffect, useRef, useState} from 'react';
import {TourSteps} from '@/tour/Tour';
import type {TourStep} from '@/tour/steps';
import {tm} from '@/i18n';
import {getSettings, onSettingsChanged} from '@/settings';
import {createFile, currentFiles, readFileById, ROOT_PLACE, writeFileBytesById} from '@/files/gandiFiles';
import {assetUrl} from '@/embed/assetBase';
import {uploadSound} from '@/vm/upload';
import {toast} from '@/ui/toast';
import {t as i18nT} from '@/i18n';
import {encodeProjectDocument, exportRangeFor, isProjectFile, parseProjectDocument, parseProjectPayload, projectTitleOf, reuseProjectFile, safeFileTitle, uniqueProjectName} from './gandi3MusicEditorPlusProject';
import {loadPlusDraft, savePlusDraft, type PlusSample} from './gandi3MusicEditorPlusDraft';

if (typeof window !== 'undefined') {
    (window as unknown as {__GMW_NOTIFY__?: typeof toast}).__GMW_NOTIFY__ = toast;
}

type Props = {
    targetId?: string | null;
    followMedia?: unknown;
    active?: boolean;
    /** 角色 + 当前乐曲；不同普通乐曲各有一份 Plus 草稿。 */
    sessionKey?: string;
    prepareGuide?: () => void;
    finishGuide?: () => void;
    connect?: (ui: WorkshopInstance | null) => void;
    openSong?: (id: string, json: string, name: string) => boolean;
    bindFile?: (id: string | null) => void;
};

type Any = Record<string, any>;
type WorkshopInstance = Any & {destroy?: () => void};

type GmwWindow = {
    __GMW__?: {
        UI?: {Workshop?: new (opts: Any) => WorkshopInstance};
        Model?: Any;
        Engine?: Any;
        Midi?: Any;
        Wav?: Any;
    };
};

let loading: Promise<void> | null = null;



const gmwReady = (): Promise<void> => {
    if ((window as unknown as GmwWindow).__GMW__) return Promise.resolve();
    if (loading) return loading;
    loading = new Promise<void>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = assetUrl('gandi3-music-editor-plus.js');
        script.async = true;
        script.addEventListener('load', () => resolve());
        script.addEventListener('error', () => reject(new Error('gandi3-music-editor-plus.js')));
        document.head.appendChild(script);
    });
    return loading;
};

const download = (name: string, data: BlobPart, type: string) => {
    const url = URL.createObjectURL(new Blob([data], {type}));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};

const pickFile = (accept: string): Promise<File | null> => new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    const finish = (file: File | null) => { input.remove(); resolve(file); };
    input.addEventListener('change', () => finish(input.files?.[0] ?? null), {once: true});
    input.addEventListener('cancel', () => finish(null), {once: true});
    document.body.appendChild(input);
    input.click();
});

const GUIDE_KEY = 'gandi3.musicPlus.tourSeen';
let guideShown = false;
const musicGuide = (root: HTMLElement, ui: WorkshopInstance): TourStep[] => {
    let started = false;
    const spot = (selector: string) => () => Array.from(root.querySelectorAll(selector))
        .filter(el => el.getClientRects().length > 0);
    return [
        {id: 'welcome', title: tm('欢迎使用 Gandi3 mEP'), body: tm('从四个音符开始，写一段自己的旋律。跟着高亮区域试一试，或随时跳过。')},
        {id: 'tracks', title: tm('选一条乐器轨'), body: tm('点钢琴轨的名字选中它。MASTER 控制整首歌的音量，不用在这里写音符。'), targets: spot('.gmw-strips')},
        {id: 'notes', title: tm('写下第一小节'), body: tm('点轨道右边的空白处，再点出现的 +Clip。双击乐段，或右键点乐段选「编辑」，在网格里从左到右点四下。位置越高，音调越高。'), targets: spot('.gmw-surface')},
        {id: 'rewind', title: tm('从头开始'), body: tm('点击高亮的回到开头按钮，把播放头移回起点。'), targets: spot('.gmw-transport button:has(.gmw-ico.rewind)'), advanceOnClick: true},
        {id: 'play', title: tm('试听旋律'), body: tm('点击播放键让时间线走起来。空白工程还没有音符，看到播放头移动就对了。'), targets: spot('.gmw-play'), advanceOnClick: true},
        {id: 'pause', title: tm('暂停试听'), body: tm('再点一次播放键暂停，保留当前位置。正常播放会走完最后一个音所在的小节。'), targets: spot('.gmw-play'), advanceOnClick: true,
            completed: () => {
                if (ui.playing) started = true;
                return started && !ui.playing;
            }},
        {id: 'tempo', title: tm('调整速度和录音'), body: tm('上下拖动 BPM 改变速度。需要录入演奏时，打开 REC 再弹底部键盘，结束时再点 REC。'), targets: spot('.gmw-transport')},
        {id: 'edit', title: tm('整理乐段'), body: tm('拖动乐段可以移动它。复制后右键或长按空白处粘贴；要切片或合并，打开乐段菜单里的「更多」。'), targets: spot('.gmw-surface')},
        {id: 'fx', title: tm('给旋律加一点空间'), body: tm('点右侧箭头打开 FX，在「添加模块」里选混响。效果链从上到下依次处理；长按模块标题后，卡片会跟随手指或鼠标移动，松开时按落点调整顺序；拖到另一条轨道的 FX 窗口会复制一份并放在链尾。点电源图标启用或旁通模块。'), targets: spot('.gmw-edge-fx')},
        {id: 'automation', title: tm('让参数跟着音乐变化'), body: tm('先调一下 FX 旋钮，再从轨道菜单新建自动化。进入自动化乐段后，点按加点，拖动绘制曲线，电脑按 Shift 拖动、触屏长按拖动可框选。')},
        {id: 'windows', title: tm('一边编曲，一边混音'), body: tm('在「设置 → 通用 → 音乐编辑器Plus」选择多窗口模式。播放栏的「⋯」可以拆出钢琴，不同轨道也可以各开一个 FX 窗口；FX 窗口之间可以直接拖动复制效果。')},
        {id: 'save', title: tm('把乐曲留在作品里'), body: tm('点击高亮的项目菜单继续。在「工程」里填写曲名并保存。「另存」可导出 ZIP 备份或 WAV 音频。'), targets: spot('.gmw-project-btn'), advanceOnClick: true},
        {id: 'done', title: tm('轮到你了'), body: tm('想从一首完整的歌开始？先保存当前工程，再选「工程 → 模板 → 圣诞夜的小邮车」。在「关于」里可以重看本教程。')}
    ];
};

export default function Gandi3MusicEditorPlus({targetId, active = true, sessionKey, connect, openSong, bindFile, prepareGuide, finishGuide}: Props) {
    const bridge = useRef({connect, openSong, bindFile, prepareGuide});
    bridge.current = {connect, openSong, bindFile, prepareGuide};
    const hostRef = useRef<HTMLDivElement>(null);
    const uiRef = useRef<WorkshopInstance | null>(null);
    const fileIdRef = useRef<string | null>(null);
    const [failed, setFailed] = useState(false);
    const [replay, setReplay] = useState(false);
    const [ready, setReady] = useState(false);
    const [guide, setGuide] = useState<TourStep[] | null>(null);
    useEffect(() => {
        if (!replay || !active || !hostRef.current || !uiRef.current) return;
        setGuide(musicGuide(hostRef.current, uiRef.current));
        setReplay(false);
    }, [replay, active]);
    useEffect(() => {
        if (!ready || !active || guideShown) return;
        const start = () => {
            const root = hostRef.current;
            if (guideShown) return true;
            if (!root?.isConnected || !root.getClientRects().length || document.querySelector('.tour, .loader-inner')) return false;
            guideShown = true;
            try {
                if (window.localStorage.getItem(GUIDE_KEY)) return true;
                window.localStorage.setItem(GUIDE_KEY, '1');
            } catch { /* 无本地存储时，仅在本次会话展示一次。 */ }
            if (uiRef.current) setGuide(musicGuide(root, uiRef.current));
            return true;
        };
        if (start()) return;
        const timer = window.setInterval(() => { if (start()) window.clearInterval(timer); }, 200);
        return () => window.clearInterval(timer);
    }, [active, ready]);

    useEffect(() => {
        const off = onSettingsChanged(() => {
            try { uiRef.current?.refreshFxLabels?.(); } catch { /* 插件尚未初始化 */ }
        });
        return off;
    }, []);
    useEffect(() => {
        if (active) return;
        // 隐藏时停掉 Plus 的播放，并把焦点还给当前标签页。
        try {
            uiRef.current?.cancelPendingPlay?.();
            if (uiRef.current?.playing) uiRef.current.togglePlay();
            else uiRef.current?.engine?.stop(false);
        } catch { /* 忽略 */ }
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && hostRef.current?.contains(focused)) focused.blur();
    }, [active]);

    useEffect(() => {
        let disposed = false;
        const cacheKey = sessionKey || targetId || 'default';

        const boot = () => {
            if (disposed || !hostRef.current || uiRef.current) return;
            const gmw = (window as unknown as GmwWindow).__GMW__;
            if (!gmw || !gmw.UI || !gmw.UI.Workshop) return;
            const Model = gmw.Model!;
            const Midi = gmw.Midi!;
            const Engine = gmw.Engine!;
            const Wav = gmw.Wav!;
            const cached = loadPlusDraft(cacheKey);
            // 草稿是自己写的完整快照，必须无损恢复；deserialize 会补默认值、截断音高。
            let initial = Model.applyTemplate('blank');
            let restoredFileId: string | null = null;
            let restoredSamples: Map<string, PlusSample> | undefined;
            if (cached) {
                try {
                    initial = Model.deserialize(JSON.stringify(parseProjectPayload(cached.json)));
                    restoredFileId = cached.fileId;
                    restoredSamples = cached.samples;
                } catch { /* 坏草稿退回空白，不继承原文件绑定。 */ }
            }
            const ui = new gmw.UI.Workshop({inputMode: () => getSettings().musicPlusInput, flmDescriptions: () => getSettings().musicPlusFlmDescriptions, host: hostRef.current, project: initial});
            ui.engine.replaceProjectSamples(restoredSamples);
            uiRef.current = ui;
            fileIdRef.current = restoredFileId;

            const projectFiles = () => currentFiles().filter(isProjectFile);

            // Capture the intended project before any async sample reads; never write to a different session.
            const portableProject = async (project: Any) => {
                const json = ui.exportProject();
                const records = new Map<string, PlusSample>();
                for (const id of Engine.sampleIds(project) as string[]) {
                    const sample = await ui.engine.sampleRecord(id) as PlusSample | null;
                    if (disposed || ui.state.project !== project) throw new Error(i18nT('Plus 工程已切换，请重试。'));
                    if (!sample?.bytes.byteLength) throw new Error(i18nT('Plus 工程缺少采样，无法完整保存或导出。'));
                    records.set(id, sample);
                }
                return {json, samples: records};
            };

            const openProjectDocument = (json: string, fileId: string | null): boolean => {
                let restored: ReturnType<typeof parseProjectDocument>;
                try {
                    restored = parseProjectDocument(json);
                } catch {
                    toast.warn(i18nT('文件不是有效的 Plus 工程。'));
                    return false;
                }
                ui.setProject(Model.deserialize(JSON.stringify(restored.project)), restored.samples);
                fileIdRef.current = fileId;
                toast.success(i18nT('已打开工程'));
                return true;
            };

            const exportRange = () => exportRangeFor(
                !!ui.state.exportRange,
                ui.state.loop,
                Model.totalBeats(ui.state.project)
            );

            const renderWav = async (project: Any, range: ReturnType<typeof exportRange>, onlyTrackId?: string) => {
                const session = ui.engine.projectSamples;
                const tracks = Engine.renderTracks(project, onlyTrackId);
                const samples = await ui.engine.loadSamples({...project, tracks});
                if (disposed || session !== ui.engine.projectSamples) throw new Error(i18nT('Plus 工程已切换，请重试。'));
                if (samples.loaded !== samples.total) throw new Error(i18nT('Plus 工程缺少采样，无法完整保存或导出。'));
                const buffer = await ui.engine.render(project, {
                    sampleRate: 44100, fromBeat: range.from, toBeat: range.to,
                    tail: range.loopOnly ? 0 : undefined, onlyTrackId
                });
                if (disposed || session !== ui.engine.projectSamples) throw new Error(i18nT('Plus 工程已切换，请重试。'));
                const channels: Float32Array[] = [];
                for (let index = 0; index < buffer.numberOfChannels; index += 1) {
                    channels.push(buffer.getChannelData(index));
                }
                return Wav.encode(channels, buffer.sampleRate);
            };

            let saving = false;
            ui.callbacks = {
                openTutorial: () => {
                    if (disposed || !hostRef.current) return;
                    bridge.current.prepareGuide?.();
                    setReplay(true);
                },
                // 插件里「新建工程」/套用模板也会走 setProject，必须同时断开旧文件绑定。
                projectReplaced: () => { fileIdRef.current = null; bridge.current.bindFile?.(null); },
                saveProject: async () => {
                    if (saving) return;
                    saving = true;
                    const project = ui.state.project;
                    const fileId = fileIdRef.current;
                    try {
                        const title = project.title || i18nT('未命名工程');
                        const snapshot = await portableProject(project);
                        if (disposed || ui.state.project !== project || fileIdRef.current !== fileId) return;
                        const savedAt = Date.now();
                        const json = encodeProjectDocument(snapshot.json, snapshot.samples, savedAt);
                        const files = currentFiles();
                        const opened = reuseProjectFile(files, fileId);
                        // Opening a file binds only that ID. A new song never overwrites a namesake.
                        if (opened) writeFileBytesById(opened.id, new TextEncoder().encode(json));
                        else fileIdRef.current = createFile(uniqueProjectName(title, files), 'Json', json, ROOT_PLACE, 'json').id;
                        bridge.current.bindFile?.(fileIdRef.current);
                        ui.markProjectSaved(savedAt);
                        toast.success(i18nT('工程已保存到作品文件'));
                    } catch (error) {
                        if (!disposed) toast.warn(i18nT('保存失败：') + ((error as Error)?.message || error));
                    } finally {
                        saving = false;
                    }
                },
                listProjects: () => projectFiles().map(file => ({
                    id: file.id,
                    name: projectTitleOf(file),
                    size: file.size || 0
                })),
                openProjectById: (id: string): boolean => {
                    try {
                        const json = readFileById(id);
                        if (!json) { toast.warn(i18nT('找不到这个工程')); return false; }
                        if (bridge.current.openSong) {
                            const file = projectFiles().find(item => item.id === id);
                            if (!file) return false;
                            return bridge.current.openSong(id, json, projectTitleOf(file));
                        }
                        return openProjectDocument(json, id);
                    } catch (error) {
                        toast.warn(i18nT('工程文件打不开：') + ((error as Error)?.message || error));
                        return false;
                    }
                },
                downloadProject: async () => {
                    const project = ui.state.project;
                    try {
                        const title = safeFileTitle(project.title || i18nT('工程'));
                        const {json, samples} = await portableProject(project);
                        if (!disposed && ui.state.project === project) {
                            download(`${title}.gmw.json`, encodeProjectDocument(json, samples), 'application/json');
                        }
                    } catch (error) {
                        if (!disposed) toast.warn(i18nT('导出失败：') + ((error as Error)?.message || error));
                    }
                },
                openProject: async () => {
                    const previous = ui.state.project;
                    const file = await pickFile('.json');
                    if (!file || disposed || ui.state.project !== previous) return;
                    try {
                        const json = await file.text();
                        if (!disposed && ui.state.project === previous) openProjectDocument(json, null);
                    } catch (error) {
                        if (!disposed) toast.warn(i18nT('工程文件打不开：') + ((error as Error)?.message || error));
                    }
                },
                exportMidi: () => download(
                    `${safeFileTitle(ui.state.project.title || i18nT('工程'))}.mid`,
                    Midi.write(ui.state.project), 'audio/midi'
                ),
                importMidi: async () => {
                    const previous = ui.state.project;
                    const file = await pickFile('.mid,.midi');
                    if (!file || disposed || ui.state.project !== previous) return;
                    try {
                        const bytes = await file.arrayBuffer();
                        if (disposed || ui.state.project !== previous) return;
                        ui.setProject(Midi.parse(new Uint8Array(bytes)));
                        fileIdRef.current = null;
                        toast.success(i18nT('MIDI 已导入'));
                    } catch (error) {
                        toast.warn(i18nT('MIDI 导入失败：') + ((error as Error)?.message || error));
                    }
                },
                importMidiTracks: async () => {
                    const project = ui.state.project;
                    const file = await pickFile('.mid,.midi');
                    if (!file || disposed || ui.state.project !== project) return;
                    try {
                        const bytes = await file.arrayBuffer();
                        if (disposed || ui.state.project !== project) return;
                        const parsed = Midi.parse(new Uint8Array(bytes));
                        let endBeat = Model.totalBeats(project);
                        parsed.tracks.forEach((item: Any) => {
                            const track = Model.addTrack(project, {name: item.name, inst: item.inst});
                            item.notes.forEach((note: Any) => {
                                Model.addNote(track, note.pitch, note.start, note.dur, note.vel);
                                endBeat = Math.max(endBeat, note.start + note.dur);
                            });
                            Model.sortNotes(track);
                        });
                        project.bars = Math.max(project.bars, Math.ceil(endBeat / project.beatsPerBar));
                        ui.commit();
                        ui.refreshAll();
                        toast.success(i18nT('已新建 {n} 条轨道', {n: parsed.tracks.length}));
                    } catch (error) {
                        toast.warn(i18nT('MIDI 导入失败：') + ((error as Error)?.message || error));
                    }
                },
                exportMidiTrack: (id: string) => {
                    const track = ui.state.project.tracks.find((item: Any) => item.id === id);
                    if (!track) return;
                    download(
                        `${safeFileTitle(track.name || i18nT('轨道'))}.mid`,
                        Midi.write({...ui.state.project, tracks: [track]}), 'audio/midi'
                    );
                },
                exportWav: async () => {
                    if (!targetId) { toast.warn(i18nT('先选中一个角色')); return; }
                    try {
                        toast.info(i18nT('正在渲染 WAV…'));
                        const range = exportRange();
                        const project = JSON.parse(ui.exportProject()).project;
                        const bytes = await renderWav(project, range);
                        if (disposed) return;
                        const file = new File(
                            [bytes],
                            `${safeFileTitle(project.title || i18nT('Gandi3 音乐编辑器 Plus'))}.wav`,
                            {type: 'audio/wav'}
                        );
                        await uploadSound(file, targetId);
                        toast.success(i18nT('已作为声音素材加入当前角色'));
                    } catch (error) {
                        toast.warn(i18nT('导出失败：') + ((error as Error)?.message || error));
                    }
                },
                exportStems: async () => {
                    const range = exportRange();
                    const project = JSON.parse(ui.exportProject()).project;
                    const session = ui.engine.projectSamples;
                    for (const track of project.tracks) {
                        if (disposed || session !== ui.engine.projectSamples) return;
                        try {
                            const bytes = await renderWav(project, range, track.id);
                            if (disposed || session !== ui.engine.projectSamples) return;
                            download(`${safeFileTitle(track.name || i18nT('轨道'))}.wav`, bytes, 'audio/wav');
                        } catch (error) {
                            if (!disposed && session === ui.engine.projectSamples) {
                                toast.warn(i18nT('分轨 {name} 导出失败：{message}', {
                                    name: track.name, message: (error as Error)?.message || String(error)
                                }));
                            }
                        }
                    }
                }
            };
            bridge.current.connect?.(ui);
            setReady(true);
        };

        gmwReady().then(boot).catch(() => {
            if (!disposed) setFailed(true);
            if (import.meta.env.DEV) toast.warn(i18nT('音乐编辑器加载失败'));
        });

        return () => {
            disposed = true;
            bridge.current.connect?.(null);
            if (uiRef.current) {
                try {
                    savePlusDraft(cacheKey, {
                        json: uiRef.current.exportProject(),
                        fileId: fileIdRef.current,
                        samples: uiRef.current.engine.projectSamples
                    });
                } catch {
                    /* 卸载时存不下草稿就放弃缓存 */
                }
            }
            if (uiRef.current?.destroy) {
                try { uiRef.current.destroy(); } catch { /* 忽略 */ }
            }
            uiRef.current = null;
        };
    }, [targetId, sessionKey]);

    if (failed) {
        return (
            <div className="s2-empty" style={{padding: 24}}>
                <p>{i18nT('音乐编辑器加载失败，请刷新页面重试。')}</p>
                <button className="s2-btn" onClick={() => window.location.reload()}>{i18nT('重新加载')}</button>
            </div>
        );
    }

    return (
        <>
        {guide && active ? <TourSteps guide={guide} onClose={() => { setGuide(null); uiRef.current?.closeDrawers(); finishGuide?.(); }} /> : null}
        <div
            className="gandi3-editor-plus-host"
            ref={hostRef}
            style={{position: 'absolute', inset: 0, overflow: 'hidden'}}
        />
        </>
    );
}

import React, {createContext, useContext, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {useDock} from '@/dock/DockContext';
import {findGroupOf, panelsIn} from '@/dock/model';
import {panelId} from '@/panels/registry';
import {isShown} from '@/files/followView';
import {useSettings} from '@/settings';
import {t} from '@/i18n';
import Gandi3MusicEditorPlus from './Gandi3MusicEditorPlus';

const PANEL = panelId('musicPlus');
type Session = {targetId: string; key: string; followMedia: boolean};
const Open = createContext<((session: Session) => void) | null>(null);
const Host = createContext<HTMLElement | null>(null);
export const useOpenMusicPlus = () => useContext(Open);

export function MusicPlusPanel() {
    const host = useContext(Host);
    const slot = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        if (!host || !slot.current) return;
        slot.current.appendChild(host);
        return () => host.remove();
    }, [host]);
    return host ? <div ref={slot} className="s2-plus-workshop is-active" /> : (
        <div className="s2-empty">{t('请从声音列表打开或新建乐曲Plus')}</div>
    );
}

export function MusicPlusGroup({children}: {children: React.ReactNode}) {
    const dock = useDock();
    const {musicPlusMode} = useSettings();
    const [session, setSession] = useState<Session | null>(null);
    const [host] = useState(() => {
        const element = document.createElement('div');
        element.className = 's2 s2-shell';
        element.style.height = '100%';
        return element;
    });
    const group = findGroupOf(dock.layout.root, PANEL);
    const win = dock.layout.floating.find(w => w.panels.includes(PANEL));
    const placed = panelsIn(dock.layout).includes(PANEL);
    const sounds = panelId('sounds', session?.followMedia ? null : session?.targetId);
    const previous = useRef({session: null as Session | null, mode: musicPlusMode});
    useLayoutEffect(() => {
        if (dock.followLocked) return;
        const opening = session && previous.current?.session !== session;
        const switching = previous.current?.mode !== musicPlusMode;
        if (!opening && (!placed || !switching)) return;
        if (placed && dock.locked && switching && !opening) return;
        previous.current = {session, mode: musicPlusMode};
        if (placed && (dock.locked || !switching || (musicPlusMode === 'floating' ? win : group))) {
            if (opening) {
                dock.activate(PANEL);
                if (win) dock.raiseFloating(win.id);
            }
            return;
        }
        if (musicPlusMode === 'floating') {
            const area = document.querySelector('.dock-root')?.getBoundingClientRect();
            const width = area?.width || window.innerWidth;
            const height = area?.height || window.innerHeight;
            const rect = {x: (area?.left ?? 0) + 8, y: (area?.top ?? 0) + 8,
                width: Math.max(1, Math.min(1120, width - 16)), height: Math.max(1, Math.min(760, height - 16))};
            if (!placed) dock.openAt(PANEL, rect);
            // openAt 会恢复上次关闭前的停靠位置；此时还需按新设置浮出。
            if (placed || dock.layout.places?.[PANEL]?.kind === 'dock') {
                if (group?.active === PANEL && group.panels.includes(sounds)) dock.activate(sounds);
                dock.float(PANEL, rect);
            }
        } else {
            const anchor = findGroupOf(dock.layout.root, sounds) ? sounds : panelId('blocks');
            const target = findGroupOf(dock.layout.root, anchor);
            if (!win) dock.openBeside(PANEL, anchor, {adjacent: true, fresh: true});
            else if (target) dock.drop(PANEL, target.id, 'center');
            else dock.dockBack(PANEL);
        }
    }, [dock, group, musicPlusMode, placed, session, sounds, win]);

    const active = dock.layout.maximised === PANEL || isShown(dock.layout, PANEL);
    return (
        <Open.Provider value={dock.followLocked ? null : setSession}>
            <Host.Provider value={session ? host : null}>{children}</Host.Provider>
            {placed && session && createPortal(
                <Gandi3MusicEditorPlus key={session.key} targetId={session.targetId}
                    sessionKey={session.key} active={active} />, host)}
        </Open.Provider>
    );
}

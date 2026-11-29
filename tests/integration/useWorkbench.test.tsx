import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useWorkbench } from '../../src/renderer/useWorkbench';
import type { PidexApi, WorkspaceCatalog } from '../../src/renderer/api';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const catalog: WorkspaceCatalog = {
  roots: [
    {
      dirName: 'api',
      name: 'api',
      cwd: '/code/api',
      branch: 'main',
      sessionCount: 0,
      lastActive: '',
      availability: 'available',
    },
    {
      dirName: 'web',
      name: 'web',
      cwd: '/code/web',
      branch: 'web',
      sessionCount: 0,
      lastActive: '',
      availability: 'available',
    },
  ],
  groups: [{ id: 'commerce', name: 'Commerce', rootIds: ['api', 'web'] }],
  selected: { groupId: 'commerce', rootId: 'api' },
};
function apiFixture() {
  const fixture = {
    workspaceCatalog: vi
      .fn<PidexApi['workspaceCatalog']>()
      .mockResolvedValue(catalog),
    selectWorkspace: vi
      .fn<PidexApi['selectWorkspace']>()
      .mockResolvedValue(undefined),
    sessions: vi.fn<PidexApi['sessions']>().mockResolvedValue([]),
    settings: vi.fn<PidexApi['settings']>().mockResolvedValue({
      data: { model: '', provider: '', thinking: 'medium' },
    }),
    models: vi.fn<PidexApi['models']>().mockResolvedValue({ data: [] }),
    inspectWorkspace: vi
      .fn<PidexApi['inspectWorkspace']>()
      .mockResolvedValue({ data: { branch: '', files: [], changes: [] } }),
    sessionTree: vi.fn<PidexApi['sessionTree']>(),
    previewSession: vi.fn<PidexApi['previewSession']>(),
    onSessionEvent: vi.fn<PidexApi['onSessionEvent']>(() => () => {}),
    onSessionExit: vi.fn<PidexApi['onSessionExit']>(() => () => {}),
  } satisfies Partial<PidexApi>;
  vi.stubGlobal('pidex', fixture);
  return fixture;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('exited session recovery', () => {
  const source = {
    cwd: '/code/api', id: 'saved', file: '/sessions/exited.jsonl',
    title: 'Saved task', model: '', timestamp: '', messageCount: 1,
  };
  async function exitedFixture(file: string | undefined = source.file) {
    const fixture = Object.assign(apiFixture(), {
      openSession: vi.fn<PidexApi['openSession']>().mockResolvedValue({
        sessionId: 'runtime', state: { sessionFile: file },
      }),
      sessionCommands: vi.fn().mockResolvedValue({ commands: [] }),
      sendPrompt: vi.fn().mockResolvedValue({ success: true }),
    });
    fixture.sessionTree.mockResolvedValue({ data: { leafId: 'latest', canContinue: true, nodes: [] } });
    fixture.previewSession.mockResolvedValue({ data: [
      { role: 'user', content: [{ type: 'text', text: 'Saved request' }] },
    ] });
    const hook = renderHook(useWorkbench);
    await waitFor(() => expect(hook.result.current.detailsRoot).toBe('api'));
    await act(async () => { await hook.result.current.send('Original task'); });
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    act(() => {
      hook.result.current.onDraft('Keep this unsent follow-up');
      fixture.onSessionExit.mock.calls[0][0]({ sessionId: 'runtime' });
    });
    await waitFor(() => expect(hook.result.current.tabs[0].exited).toBe(true));
    // Let the exit-triggered workspace refresh settle before arranging lookup results.
    await act(async () => {});
    return { ...hook, fixture };
  }

  it('refreshes and previews only the exited archive without starting Pi or losing drafts', async () => {
    const { result, fixture } = await exitedFixture();
    fixture.sessions.mockResolvedValue([{ ...source, file: '/sessions/unrelated.jsonl' }, source]);
    await act(async () => { await result.current.previewExitedSession(); });
    expect(result.current.view).toBe('history');
    expect(result.current.preview).toMatchObject({ info: source, entryId: 'latest', ready: true });
    expect(fixture.sessionTree).toHaveBeenCalledExactlyOnceWith(source.file);
    expect(fixture.previewSession).toHaveBeenCalledExactlyOnceWith(source.file, 'latest');
    expect(fixture.openSession).toHaveBeenCalledTimes(1);
    expect(fixture.sendPrompt).toHaveBeenCalledTimes(1);
    act(() => result.current.onDraft('Separate saved-history draft'));
    act(() => result.current.activateTab(result.current.tabs[0]));
    expect(result.current.draft).toBe('Keep this unsent follow-up');
    await act(async () => { await result.current.previewExitedSession(); });
    expect(result.current.draft).toBe('Separate saved-history draft');
  });

  it.each(['missing', 'wrong root', 'failed lookup', 'unreadable'])(
    'keeps the transcript and draft when the saved archive is %s', async (kind) => {
      const { result, fixture } = await exitedFixture();
      if (kind === 'failed lookup') fixture.sessions.mockRejectedValue(new Error('History unavailable'));
      else fixture.sessions.mockResolvedValue(kind === 'missing'
        ? [{ ...source, file: '/sessions/unrelated.jsonl' }]
        : [{ ...source, cwd: kind === 'wrong root' ? '/code/web' : source.cwd }]);
      if (kind === 'unreadable') fixture.sessionTree.mockResolvedValue({ error: 'Archive unreadable' });
      await act(async () => { await result.current.previewExitedSession(); });
      expect(result.current.error).toContain(kind === 'failed lookup' ? 'History unavailable'
        : kind === 'unreadable' ? 'Archive unreadable' : 'could not be found');
      expect(result.current.preview?.ready).not.toBe(true);
      act(() => result.current.activateTab(result.current.tabs[0]));
      expect(result.current.draft).toBe('Keep this unsent follow-up');
      expect(result.current.active?.entries).toContainEqual(expect.objectContaining({ kind: 'user', text: 'Original task' }));
      expect(result.current.busy).toBe(false);
      expect(fixture.openSession).toHaveBeenCalledTimes(1);
      expect(fixture.sendPrompt).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['root', 'view', 'tab'])('ignores delayed recovery after switching %s', async (destination) => {
    const { result, fixture } = await exitedFixture();
    const pending = deferred<Awaited<ReturnType<PidexApi['sessions']>>>();
    fixture.sessions.mockReturnValueOnce(pending.promise);
    let lookup!: Promise<void>;
    act(() => { lookup = result.current.previewExitedSession(); });
    if (destination === 'root') act(() => result.current.selectWorkspace(catalog.roots[1]));
    else if (destination === 'view') act(() => result.current.navigate('changes'));
    else act(() => result.current.activateTab(result.current.tabs[0]));
    await act(async () => { pending.resolve([source]); await lookup; });
    expect(result.current.view).toBe(destination === 'root' ? 'new' : destination === 'view' ? 'changes' : 'session');
    expect(result.current.error).toBe('');
    expect(fixture.sessionTree).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(false);
  });

  it('does not guess an archive when Pi provided no path', async () => {
    const { result, fixture } = await exitedFixture('');
    fixture.sessions.mockClear().mockResolvedValue([source]);
    await act(async () => { await result.current.previewExitedSession(); });
    expect(fixture.sessions).not.toHaveBeenCalled();
    expect(result.current.view).toBe('session');
    expect(fixture.sessionTree).not.toHaveBeenCalled();
  });

  it('prepares an exited snapshot without an archive and preserves both roots drafts', async () => {
    const { result, fixture } = await exitedFixture('');
    act(() => result.current.selectWorkspace(catalog.roots[1]));
    act(() => result.current.onDraft('Existing destination task'));
    act(() => result.current.activateTab(result.current.tabs[0]));
    fixture.sessions.mockClear();
    act(() => result.current.prepareHandoff('web'));
    expect(result.current.view).toBe('new');
    expect(result.current.ws?.cwd).toBe('/code/web');
    expect(result.current.active).toBeNull();
    expect(result.current.draft).toMatch(/^Existing destination task\n\n---\n\n/);
    expect(result.current.draft).toContain('## Retained transcript');
    expect(result.current.draft).toContain('It ran in `/code/api`.');
    expect(result.current.draft).toContain('Original task');
    expect(result.current.draft).not.toContain('Keep this unsent follow-up');
    expect(result.current.draft).not.toContain('## Saved selection');
    expect(fixture.sessionTree).not.toHaveBeenCalled();
    expect(fixture.previewSession).not.toHaveBeenCalled();
    expect(fixture.openSession).toHaveBeenCalledOnce();
    expect(fixture.sendPrompt).toHaveBeenCalledOnce();
    const prepared = result.current.draft;
    act(() => result.current.activateTab(result.current.tabs[0]));
    expect(result.current.draft).toBe('Keep this unsent follow-up');
    act(() => result.current.selectWorkspace(catalog.roots[1]));
    expect(result.current.draft).toBe(prepared);
  });

  it('rejects unavailable or same-root exited handoffs and live or empty transcripts', async () => {
    const { result, fixture } = await exitedFixture();
    fixture.workspaceCatalog.mockResolvedValue({
      ...catalog,
      roots: [catalog.roots[0], { ...catalog.roots[1], availability: 'missing' }],
    });
    await act(async () => { await result.current.refresh(); });
    for (const root of ['api', 'web', 'unknown']) {
      act(() => result.current.prepareHandoff(root));
      expect(result.current.view).toBe('session');
      expect(result.current.draft).toBe('Keep this unsent follow-up');
    }
    fixture.workspaceCatalog.mockResolvedValue(catalog);
    await act(async () => { await result.current.refresh(); });
    fixture.openSession.mockResolvedValue({ sessionId: 'empty-runtime', state: {} });
    fixture.sendPrompt.mockRejectedValueOnce(new Error('Prompt refused'));
    act(() => result.current.navigate('new'));
    await act(async () => { await result.current.send('Refused task'); });
    act(() => result.current.prepareHandoff('web'));
    expect(result.current.view).toBe('session');
    expect(result.current.active?.exited).toBe(false);
    act(() => fixture.onSessionExit.mock.calls[0][0]({ sessionId: 'empty-runtime' }));
    expect(result.current.active?.entries).toEqual([]);
    act(() => result.current.prepareHandoff('web'));
    expect(result.current.ws?.cwd).toBe('/code/api');
    expect(fixture.sessionTree).not.toHaveBeenCalled();
    expect(fixture.previewSession).not.toHaveBeenCalled();
  });
});

describe('unread session activity', () => {
  function runtimeFixture() {
    const fixture = apiFixture();
    return Object.assign(fixture, {
      openSession: vi.fn<PidexApi['openSession']>().mockImplementation(async ({ cwd }) => ({
        sessionId: cwd === '/code/api' ? 'api-runtime' : 'web-runtime',
      })),
      sessionCommands: vi.fn().mockResolvedValue({ commands: [] }),
      sendPrompt: vi.fn().mockResolvedValue({ success: true }),
    });
  }

  it('acknowledges only the opened tab when two sessions share a root', async () => {
    const fixture = runtimeFixture();
    fixture.openSession
      .mockResolvedValueOnce({ sessionId: 'first' })
      .mockResolvedValueOnce({ sessionId: 'second' });
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.ws?.name).toBe('api'));
    await act(async () => { await result.current.send('First task'); });
    act(() => result.current.navigate('new'));
    await act(async () => { await result.current.send('Second task'); });
    const onEvent = fixture.onSessionEvent.mock.calls[0][0];
    act(() => onEvent({ sessionId: 'first', event: { type: 'agent_end' } }));
    expect(result.current.tabs).toMatchObject([
      { runtimeId: 'first', unread: true },
      { runtimeId: 'second', unread: false },
    ]);
    act(() => result.current.navigate('changes'));
    act(() => onEvent({ sessionId: 'second', event: { type: 'agent_end' } }));
    expect(result.current.tabs.every((tab) => tab.unread)).toBe(true);
    act(() => result.current.activateTab(result.current.tabs[0]));
    expect(result.current.tabs.map((tab) => tab.unread)).toEqual([false, true]);
  });

  it('keeps another root completion unread until its transcript is opened', async () => {
    const fixture = runtimeFixture();
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.ws?.name).toBe('api'));
    await act(async () => { await result.current.send('Build the API'); });
    act(() => result.current.selectWorkspace(catalog.roots[1]));
    await act(async () => { await result.current.send('Build the web app'); });
    const onEvent = fixture.onSessionEvent.mock.calls[0][0];
    act(() => onEvent({ sessionId: 'api-runtime', event: { type: 'agent_end' } }));
    expect(result.current.tabs).toMatchObject([
      { runtimeId: 'api-runtime', running: false, unread: true },
      { runtimeId: 'web-runtime', running: true, unread: false },
    ]);
    act(() => result.current.navigate('changes'));
    act(() => result.current.navigate('new'));
    expect(result.current.tabs[0].unread).toBe(true);
    act(() => result.current.activateTab(result.current.tabs[0]));
    expect(result.current.ws?.name).toBe('api');
    expect(result.current.view).toBe('session');
    expect(result.current.tabs[0].unread).toBe(false);
    // A duplicate end event cannot make an acknowledged result unread again.
    act(() => result.current.selectWorkspace(catalog.roots[1]));
    act(() => onEvent({ sessionId: 'api-runtime', event: { type: 'agent_end' } }));
    expect(result.current.tabs[0].unread).toBe(false);
    // A later real turn can create a fresh unread result.
    act(() => onEvent({ sessionId: 'api-runtime', event: { type: 'agent_start' } }));
    act(() => onEvent({ sessionId: 'api-runtime', event: { type: 'agent_end' } }));
    expect(result.current.tabs[0].unread).toBe(true);
    // Returning to a root that restores the transcript also acknowledges it.
    act(() => result.current.selectWorkspace(catalog.roots[0]));
    expect(result.current.tabs[0].unread).toBe(false);
  });

  it.each(['completion', 'exit'])('marks a background %s in the selected root and clears it on return', async (kind) => {
    const fixture = runtimeFixture();
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.ws?.name).toBe('api'));
    await act(async () => { await result.current.send('Inspect this root'); });
    act(() => result.current.navigate('changes'));
    if (kind === 'exit') {
      act(() => fixture.onSessionExit.mock.calls[0][0]({ sessionId: 'api-runtime' }));
    } else {
      act(() => fixture.onSessionEvent.mock.calls[0][0]({
        sessionId: 'api-runtime', event: { type: 'agent_end' },
      }));
    }
    expect(result.current.tabs[0]).toMatchObject({ unread: true, running: false, exited: kind === 'exit' });
    act(() => result.current.navigate('session'));
    expect(result.current.tabs[0].unread).toBe(false);
  });

  it.each(['completion', 'exit'])('keeps a visible %s read', async (kind) => {
    const fixture = runtimeFixture();
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.ws?.name).toBe('api'));
    await act(async () => { await result.current.send('Inspect this root'); });
    if (kind === 'exit') {
      act(() => fixture.onSessionExit.mock.calls[0][0]({ sessionId: 'api-runtime' }));
    } else {
      act(() => fixture.onSessionEvent.mock.calls[0][0]({
        sessionId: 'api-runtime', event: { type: 'agent_end' },
      }));
    }
    expect(result.current.tabs[0]).toMatchObject({ unread: false, running: false });
  });

  it('marks an idle background exit only once and ignores unknown sessions', async () => {
    const fixture = runtimeFixture();
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.ws?.name).toBe('api'));
    await act(async () => { await result.current.send('Inspect this root'); });
    const onEvent = fixture.onSessionEvent.mock.calls[0][0];
    const onExit = fixture.onSessionExit.mock.calls[0][0];
    act(() => onEvent({ sessionId: 'api-runtime', event: { type: 'agent_end' } }));
    expect(result.current.tabs[0]).toMatchObject({ running: false, unread: false });
    act(() => result.current.selectWorkspace(catalog.roots[1]));
    act(() => onExit({ sessionId: 'unknown-runtime' }));
    expect(result.current.tabs[0].unread).toBe(false);
    act(() => onExit({ sessionId: 'api-runtime' }));
    expect(result.current.tabs[0]).toMatchObject({ exited: true, unread: true });
    act(() => result.current.activateTab(result.current.tabs[0]));
    expect(result.current.tabs[0]).toMatchObject({ exited: true, unread: false });
    act(() => result.current.navigate('new'));
    act(() => onExit({ sessionId: 'api-runtime' }));
    expect(result.current.tabs[0].unread).toBe(false);
  });
});

describe('workbench root switching', () => {
  it('previews a chosen saved conversation without launching Pi or consuming the new-session draft', async () => {
    const fixture = apiFixture();
    const source = {
      cwd: '/code/api', id: 'source', file: '/sessions/source.jsonl',
      title: 'Saved parser work', model: '', timestamp: '', messageCount: 1,
    };
    fixture.sessionTree.mockResolvedValue({ data: { leafId: 'saved', canContinue: true, nodes: [] } });
    fixture.previewSession.mockResolvedValue({ data: [
      { role: 'user', content: [{ type: 'text', text: 'Saved parser work' }] },
    ] });
    const openSession = vi.fn();
    const sendPrompt = vi.fn();
    Object.assign(fixture, { openSession, sendPrompt });
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.ws?.name).toBe('api'));
    act(() => result.current.onDraft('Keep my separate task'));
    await act(async () => {
      await result.current.previewSavedSession(source);
    });
    expect(result.current.view).toBe('history');
    expect(result.current.preview?.info.file).toBe(source.file);
    expect(result.current.preview?.entryId).toBe('saved');
    expect(result.current.draft).toBe('');
    act(() => result.current.onDraft('Unsent continuation'));
    act(() => result.current.navigate('new'));
    expect(result.current.draft).toBe('Keep my separate task');
    act(() => result.current.navigate('history'));
    expect(result.current.draft).toBe('Unsent continuation');
    expect(openSession).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('keeps inspection pending until the selected root responds and exposes inspection failures', async () => {
    const fixture = apiFixture();
    const pending = deferred<Awaited<ReturnType<PidexApi['inspectWorkspace']>>>();
    fixture.inspectWorkspace.mockImplementation((cwd) => cwd === '/code/web'
      ? pending.promise
      : Promise.resolve({ data: { branch: 'main', files: [], changes: [] } }));
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.detailsRoot).toBe('api'));
    act(() => result.current.selectWorkspace(catalog.roots[1]));
    expect(result.current.detailsRoot).not.toBe('web');
    await act(async () => pending.resolve({ error: 'Inspection failed' }));
    expect(result.current.detailsRoot).toBe('web');
    expect(result.current.details.gitError).toContain('inspection is unavailable');
    fixture.inspectWorkspace.mockResolvedValue({ data: { branch: 'web', files: [], changes: [] } });
    await act(async () => { await result.current.refresh(); });
    expect(result.current.details.gitError).toBeUndefined();
    expect(result.current.detailsRoot).toBe('web');
    fixture.inspectWorkspace.mockRejectedValue(new Error('IPC failed'));
    await act(async () => {
      await expect(result.current.refresh()).rejects.toThrow('IPC failed');
    });
    expect(result.current.details.gitError).toContain('inspection is unavailable');
    expect(result.current.detailsRoot).toBe('web');
  });

  it('previews saved work for a missing root and reports unreadable archives without starting Pi', async () => {
    const fixture = apiFixture();
    fixture.workspaceCatalog.mockResolvedValue({
      ...catalog,
      roots: [{ ...catalog.roots[0], availability: 'missing' }, catalog.roots[1]],
    });
    fixture.sessionTree.mockResolvedValue({ data: { leafId: 'saved', canContinue: true, nodes: [] } });
    fixture.previewSession.mockResolvedValue({ data: [
      { role: 'user', content: [{ type: 'text', text: 'Recover this saved task' }] },
    ] });
    const openSession = vi.fn();
    const sendPrompt = vi.fn();
    Object.assign(fixture, { openSession, sendPrompt });
    const source = {
      cwd: '/code/api', id: 'source', file: '/sessions/source.jsonl',
      title: 'Saved task', model: '', timestamp: '', messageCount: 1,
    };
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.ws?.availability).toBe('missing'));
    await act(async () => { await result.current.previewSavedSession(source); });
    expect(result.current.view).toBe('history');
    expect(result.current.preview?.entries[0]).toMatchObject({ text: 'Recover this saved task' });
    fixture.sessionTree.mockResolvedValue({ error: 'Archive no longer exists' });
    await act(async () => {
      await result.current.previewSavedSession({ ...source, file: '/sessions/removed.jsonl' });
    });
    expect(result.current.error).toBe('Archive no longer exists');
    expect(result.current.preview?.ready).toBe(false);
    expect(result.current.preview?.entries).toEqual([]);
    expect(openSession).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('prepares selected history across groups, keeps both drafts and restores the source selection', async () => {
    const fixture = apiFixture();
    fixture.workspaceCatalog.mockResolvedValue({
      ...catalog,
      groups: [
        { id: 'backend', name: 'Backend', rootIds: ['api'] },
        { id: 'frontend', name: 'Frontend', rootIds: ['web'] },
      ],
      selected: { groupId: 'backend', rootId: 'api' },
    });
    fixture.sessionTree.mockResolvedValue({ data: { leafId: 'latest', canContinue: true, nodes: [] } });
    fixture.previewSession.mockResolvedValue({ data: [
      { role: 'user', content: [{ type: 'text', text: 'Selected earlier request' }] },
    ] });
    const openSession = vi.fn();
    const sendPrompt = vi.fn();
    Object.assign(fixture, { openSession, sendPrompt });
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.ws?.name).toBe('api'));
    act(() => result.current.onDraft('Unsent source task'));
    act(() => result.current.selectWorkspace(catalog.roots[1]));
    act(() => result.current.onDraft('Keep this destination task'));
    act(() => result.current.selectWorkspace(catalog.roots[0]));
    await act(async () => {
      result.current.navigate('history');
      await result.current.showPreview({
        cwd: '/code/api', id: 'source', file: '/sessions/source.jsonl',
        title: 'Source context', model: 'original-model', timestamp: '', messageCount: 1,
      }, 'earlier');
    });
    act(() => result.current.onDraft('Unsent history continuation'));
    act(() => result.current.prepareHandoff('web'));
    expect(result.current.view).toBe('new');
    expect(result.current.ws?.cwd).toBe('/code/web');
    expect(result.current.groupId).toBe('frontend');
    expect(result.current.active).toBeNull();
    expect(result.current.draft).toMatch(/^Keep this destination task\n\n---\n\n# Source context/);
    expect(result.current.draft).toContain('Selected earlier request');
    expect(result.current.draft).toContain('It ran in `/code/api`.');
    expect(result.current.draft).toContain('- Pi session `source`.');
    expect(result.current.draft).toContain('- Source archive `/sessions/source.jsonl`.');
    expect(result.current.draft).toContain('- Selected entry `earlier`.');
    expect(result.current.draft).toContain('- Archive tip at export `latest`.');
    expect(result.current.draft).toContain('and choose Resume in new fork.');
    expect(openSession).not.toHaveBeenCalled();
    expect(sendPrompt).not.toHaveBeenCalled();
    act(() => result.current.selectWorkspace(catalog.roots[0]));
    expect(result.current.view).toBe('history');
    expect(result.current.preview?.entryId).toBe('earlier');
    expect(result.current.draft).toBe('Unsent history continuation');
    act(() => result.current.navigate('new'));
    expect(result.current.draft).toBe('Unsent source task');
    expect(fixture.previewSession).toHaveBeenCalledExactlyOnceWith('/sessions/source.jsonl', 'earlier');
  });

  it('does not prepare missing, same-root, empty or loading history handoffs', async () => {
    const fixture = apiFixture();
    fixture.sessionTree.mockResolvedValue({ data: { leafId: 'latest', canContinue: true, nodes: [] } });
    const messages = deferred<Awaited<ReturnType<PidexApi['previewSession']>>>();
    fixture.previewSession.mockReturnValue(messages.promise);
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.ws?.name).toBe('api'));
    let preview!: Promise<void>;
    act(() => {
      result.current.navigate('history');
      preview = result.current.showPreview({
        cwd: '/code/api', id: 'source', file: '/sessions/source.jsonl',
        title: 'Source context', model: '', timestamp: '', messageCount: 1,
      });
    });
    act(() => result.current.prepareHandoff('web'));
    expect(result.current.view).toBe('history');
    await act(async () => {
      messages.resolve({ data: [{ role: 'user', content: [{ type: 'text', text: 'Saved request' }] }] });
      await preview;
    });
    fixture.workspaceCatalog.mockResolvedValue({
      ...catalog,
      roots: [catalog.roots[0], { ...catalog.roots[1], availability: 'missing' }],
    });
    await act(async () => { await result.current.refresh(); });
    for (const rootId of ['api', 'web', 'unknown']) {
      act(() => result.current.prepareHandoff(rootId));
      expect(result.current.ws?.cwd).toBe('/code/api');
      expect(result.current.draft).toBe('');
    }
    fixture.workspaceCatalog.mockResolvedValue(catalog);
    await act(async () => { await result.current.refresh(); });
    fixture.previewSession.mockResolvedValue({ data: [] });
    await act(async () => { await result.current.showPreview(result.current.preview!.info); });
    act(() => result.current.prepareHandoff('web'));
    expect(result.current.view).toBe('history');
    expect(result.current.ws?.cwd).toBe('/code/api');
  });

  it('settles unfinished tool cards when their runtime exits', async () => {
    const fixture = apiFixture();
    const openSession = vi
      .fn<PidexApi['openSession']>()
      .mockResolvedValue({ sessionId: 'runtime' });
    const sessionCommands = vi
      .fn<PidexApi['sessionCommands']>()
      .mockResolvedValue({ commands: [] });
    Object.assign(fixture, { openSession, sessionCommands, sendPrompt: vi.fn().mockResolvedValue({ success: true }) });
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.ws?.name).toBe('api'));
    act(() => result.current.onDraft('Build'));
    await act(async () => { await result.current.send(); });
    await waitFor(() => expect(result.current.tabs).toHaveLength(1));
    const onEvent = fixture.onSessionEvent.mock.calls[0][0];
    const onExit = fixture.onSessionExit.mock.calls[0][0];
    act(() => {
      onEvent({
        sessionId: 'runtime',
        event: {
          type: 'tool_execution_start',
          toolCallId: 'build',
          toolName: 'bash',
          args: { command: 'build' },
        },
      });
      onEvent({
        sessionId: 'runtime',
        event: {
          type: 'tool_execution_update',
          toolCallId: 'build',
          partialResult: { content: [{ type: 'text', text: 'Partial build' }] },
        },
      });
      onExit({ sessionId: 'other-runtime' });
    });
    expect(result.current.tabs[0].entries.at(-1)).toMatchObject({ running: true });
    act(() => onExit({ sessionId: 'runtime' }));
    expect(result.current.tabs[0]).toMatchObject({
      running: false,
      exited: true,
    });
    expect(result.current.tabs[0].entries.at(-1)).toMatchObject({
      running: false,
      interrupted: true,
      output: 'Partial build',
    });
  });

  it('rejects late catalog, file, model and defaults results from a previous root', async () => {
    const fixture = apiFixture();
    const oldCatalog = deferred<WorkspaceCatalog>();
    const oldFiles =
      deferred<Awaited<ReturnType<PidexApi['inspectWorkspace']>>>();
    const oldModels = deferred<Awaited<ReturnType<PidexApi['models']>>>();
    const oldDefaults = deferred<Awaited<ReturnType<PidexApi['settings']>>>();
    fixture.inspectWorkspace.mockImplementation((cwd) =>
      cwd === '/code/api'
        ? oldFiles.promise
        : Promise.resolve({
            data: { branch: 'web', files: ['web-only.ts'], changes: [] },
          }),
    );
    fixture.models.mockImplementation((cwd) =>
      cwd === '/code/api'
        ? oldModels.promise
        : Promise.resolve({
            data: [{ id: 'web-model', name: 'Web model', provider: 'test' }],
          }),
    );
    fixture.settings.mockImplementation((cwd) =>
      cwd === '/code/api'
        ? oldDefaults.promise
        : Promise.resolve({
            data: { model: '', provider: '', thinking: 'low' },
          }),
    );
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.ws?.name).toBe('api'));
    fixture.workspaceCatalog.mockImplementationOnce(() => oldCatalog.promise);
    expect(result.current.detailsRoot).toBe('');
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    act(() => result.current.selectWorkspace(catalog.roots[1]));
    await waitFor(() =>
      expect(result.current.details.files).toEqual(['web-only.ts']),
    );
    await act(async () => {
      oldCatalog.resolve({
        ...catalog,
        roots: catalog.roots.map((r) => ({ ...r, name: 'Stale root' })),
        groups: [{ ...catalog.groups[0], name: 'Stale group' }],
      });
      oldFiles.resolve({
        data: { branch: 'api', files: ['api-only.ts'], changes: [] },
      });
      oldModels.resolve({
        data: [{ id: 'api-model', name: 'API model', provider: 'test' }],
      });
      oldDefaults.resolve({
        data: { model: '', provider: '', thinking: 'high' },
      });
    });
    expect(result.current.ws?.name).toBe('web');
    expect(result.current.groups[0].name).toBe('Commerce');
    expect(result.current.details.files).toEqual(['web-only.ts']);
    expect(result.current.detailsRoot).toBe('web');
    expect(result.current.models.map((m) => m.id)).toEqual(['web-model']);
    expect(result.current.defaults.thinking).toBe('low');
  });

  it('ignores a delayed Git mutation result after switching roots, including a round trip', async () => {
    const fixture = apiFixture();
    fixture.inspectWorkspace.mockImplementation((cwd) =>
      Promise.resolve({
        data: {
          branch: cwd,
          changes: [],
          files: [cwd === '/code/api' ? 'api.ts' : 'web.ts'],
        },
      }),
    );
    const { result } = renderHook(useWorkbench);
    await waitFor(() =>
      expect(result.current.details.files).toEqual(['api.ts']),
    );
    act(() => result.current.navigate('changes'));
    const completeApiMutation = result.current.setDetails;
    act(() => result.current.selectWorkspace(catalog.roots[1]));
    act(() => result.current.navigate('changes'));
    await waitFor(() =>
      expect(result.current.details.files).toEqual(['web.ts']),
    );
    act(() =>
      completeApiMutation({
        branch: 'stale-api',
        changes: [],
        files: ['stale-api.ts'],
      }),
    );
    expect(result.current.details.files).toEqual(['web.ts']);
    act(() => result.current.selectWorkspace(catalog.roots[0]));
    await waitFor(() =>
      expect(result.current.details.files).toEqual(['api.ts']),
    );
    act(() =>
      completeApiMutation({
        branch: 'stale-api',
        changes: [],
        files: ['stale-api.ts'],
      }),
    );
    expect(result.current.details.files).toEqual(['api.ts']);
    act(() =>
      result.current.setDetails({
        branch: 'fresh-api',
        changes: [],
        files: ['fresh-api.ts'],
      }),
    );
    expect(result.current.details.files).toEqual(['fresh-api.ts']);
  });

  it.each(['tree', 'messages'])(
    'reloads the saved archive and entry after switching away during %s loading',
    async (phase) => {
      const fixture = apiFixture();
      const source = {
        cwd: '/code/api',
        id: 'archive',
        file: '/sessions/archive.jsonl',
        title: 'Saved selection',
        model: '',
        timestamp: '',
        messageCount: 1,
      };
      const tree = { leafId: 'selected-entry', canContinue: true, nodes: [] };
      const oldTree = deferred<Awaited<ReturnType<PidexApi['sessionTree']>>>();
      const oldMessages =
        deferred<Awaited<ReturnType<PidexApi['previewSession']>>>();
      fixture.sessionTree.mockResolvedValue({ data: tree });
      fixture.previewSession.mockResolvedValue({
        data: [
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'Reloaded selected history' }],
          },
        ],
      });
      if (phase === 'tree')
        fixture.sessionTree.mockImplementationOnce(() => oldTree.promise);
      else
        fixture.previewSession.mockImplementationOnce(
          () => oldMessages.promise,
        );
      const { result } = renderHook(useWorkbench);
      await waitFor(() => expect(result.current.ws?.name).toBe('api'));
      let original!: Promise<void>;
      act(() => {
        result.current.navigate('history');
        original = result.current.showPreview(source);
      });
      await waitFor(() => expect(result.current.previewLoading).toBe(true));
      if (phase === 'messages')
        await waitFor(() =>
          expect(fixture.previewSession).toHaveBeenCalledOnce(),
        );
      act(() => result.current.selectWorkspace(catalog.roots[1]));
      await waitFor(() => expect(result.current.ws?.name).toBe('web'));
      act(() => result.current.selectWorkspace(catalog.roots[0]));
      await waitFor(() => expect(result.current.preview?.ready).toBe(true));
      expect(result.current.previewLoading).toBe(false);
      expect(result.current.preview?.entryId).toBe('selected-entry');
      expect(fixture.previewSession).toHaveBeenLastCalledWith(
        source.file,
        'selected-entry',
      );
      await act(async () => {
        oldTree.resolve({ data: tree });
        oldMessages.resolve({
          data: [
            {
              role: 'assistant',
              content: [{ type: 'text', text: 'Stale history' }],
            },
          ],
        });
        await original;
      });
      expect(JSON.stringify(result.current.preview?.entries)).toContain(
        'Reloaded selected history',
      );
      expect(JSON.stringify(result.current.preview?.entries)).not.toContain(
        'Stale history',
      );
    },
  );

  it.each(['error', 'noncontinuable'])(
    'does not retry a completed %s preview on root restoration',
    async (kind) => {
      const fixture = apiFixture();
      const source = {
        cwd: '/code/api',
        id: 'archive',
        file: '/sessions/archive.jsonl',
        title: 'Unavailable continuation',
        model: '',
        timestamp: '',
        messageCount: 0,
      };
      if (kind === 'error')
        fixture.sessionTree.mockRejectedValue(new Error('Archive unavailable'));
      else
        fixture.sessionTree.mockResolvedValue({
          data: { leafId: null, canContinue: false, nodes: [] },
        });
      fixture.previewSession.mockResolvedValue({ data: [] });
      const { result } = renderHook(useWorkbench);
      await waitFor(() => expect(result.current.ws?.name).toBe('api'));
      await act(async () => {
        result.current.navigate('history');
        await result.current.showPreview(source, null);
      });
      expect(result.current.preview?.ready).toBe(false);
      act(() => result.current.selectWorkspace(catalog.roots[1]));
      act(() => result.current.selectWorkspace(catalog.roots[0]));
      expect(result.current.previewLoading).toBe(false);
      expect(fixture.sessionTree).toHaveBeenCalledOnce();
      if (kind === 'noncontinuable')
        expect(fixture.previewSession).toHaveBeenCalledWith(source.file, null);
    },
  );

  it('restores independent drafts and views without starting or closing runtimes', async () => {
    const fixture = apiFixture();
    const { result } = renderHook(useWorkbench);
    await waitFor(() => expect(result.current.ws?.name).toBe('api'));
    act(() => result.current.onDraft('API draft'));
    act(() => result.current.navigate('files'));
    act(() => result.current.selectWorkspace(catalog.roots[1]));
    expect(result.current.draft).toBe('');
    act(() => result.current.onDraft('Web draft'));
    act(() => result.current.selectWorkspace(catalog.roots[0]));
    expect(result.current.view).toBe('files');
    expect(result.current.draft).toBe('API draft');
    act(() => result.current.selectWorkspace(catalog.roots[1]));
    expect(result.current.view).toBe('new');
    expect(result.current.draft).toBe('Web draft');
    expect(result.current.tabs).toHaveLength(0);
    expect(fixture.selectWorkspace).toHaveBeenCalledWith('commerce', 'web');
  });
});

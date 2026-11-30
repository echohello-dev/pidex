import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import type { PidexApi } from '../../src/renderer/api';

// Transcript layout is covered in Electron; keep this test on recovery actions.
vi.mock('../../src/renderer/components/Transcript', () => ({ Transcript: () => null }));
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

describe('exited tab context export', () => {
  it('copies context without an archive path and keeps the unsent draft separate', async () => {
    const root = {
      dirName: 'api', cwd: '/code/api', name: 'api', branch: 'main',
      sessionCount: 0, lastActive: '', availability: 'available' as const,
    };
    const destination = { ...root, dirName: 'web', cwd: '/code/web', name: 'web' };
    const api = {
      workspaceCatalog: vi.fn().mockResolvedValue({
        roots: [root, destination], groups: [{ id: 'group', name: 'API', rootIds: ['api', 'web'] }],
        selected: { groupId: 'group', rootId: 'api' },
      }),
      sessions: vi.fn().mockResolvedValue([]),
      settings: vi.fn().mockResolvedValue({ data: { model: '', provider: '', thinking: 'medium' } }),
      models: vi.fn().mockResolvedValue({ data: [] }),
      inspectWorkspace: vi.fn().mockResolvedValue({ data: { branch: 'main', files: [], changes: [] } }),
      openSession: vi.fn().mockResolvedValue({ sessionId: 'runtime', state: {} }),
      sessionCommands: vi.fn().mockResolvedValue({ commands: [] }),
      sendPrompt: vi.fn().mockResolvedValue({ success: true }),
      onSessionEvent: vi.fn<PidexApi['onSessionEvent']>(() => () => {}),
      onSessionExit: vi.fn<PidexApi['onSessionExit']>(() => () => {}),
      sessionTree: vi.fn(), previewSession: vi.fn(),
      selectWorkspace: vi.fn().mockResolvedValue(undefined),
    } satisfies Partial<PidexApi>;
    vi.stubGlobal('pidex', api);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<App />);
    const composer = await screen.findByRole('textbox', { name: 'Message pi' });
    fireEvent.change(composer, { target: { value: 'Recover my parser work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.sendPrompt).toHaveBeenCalledOnce());
    fireEvent.change(composer, { target: { value: 'Private unsent follow-up' } });
    await act(async () => { api.onSessionExit.mock.calls[0][0]({ sessionId: 'runtime' }); });
    expect(screen.getByRole('region', { name: 'Session recovery' })).toHaveTextContent('without providing a saved archive');
    expect(screen.queryByRole('button', { name: 'Preview saved session' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Copy context' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    const copied = writeText.mock.calls[0][0];
    expect(copied).toContain('## Retained transcript');
    expect(copied).toContain('Recover my parser work');
    expect(copied).not.toContain('Private unsent follow-up');
    expect(composer).toHaveValue('Private unsent follow-up');
    expect(composer).toBeDisabled();
    expect(api.openSession).toHaveBeenCalledOnce();
    expect(api.sendPrompt).toHaveBeenCalledOnce();
    expect(api.sessionTree).not.toHaveBeenCalled();
    expect(api.previewSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Continue in another root'));
    expect(screen.getByRole('form', { name: 'Prepare context handoff' }))
      .toHaveTextContent('This window snapshot may be incomplete.');
    fireEvent.change(screen.getByLabelText('Destination root'), { target: { value: 'web' } });
    fireEvent.click(screen.getByRole('button', { name: 'Prepare draft' }));
    await screen.findByRole('heading', { name: 'Start a session' });
    const prepared = (screen.getByRole('textbox', { name: 'Message pi' }) as HTMLTextAreaElement).value;
    expect(prepared).toContain('## Retained transcript');
    expect(prepared).toContain('Recover my parser work');
    expect(prepared).not.toContain('Private unsent follow-up');
    expect(api.openSession).toHaveBeenCalledOnce();
    expect(api.sendPrompt).toHaveBeenCalledOnce();
    expect(api.sessionTree).not.toHaveBeenCalled();
    expect(api.previewSession).not.toHaveBeenCalled();
  });
});

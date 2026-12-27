import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { SecretNote, SecretVault } from '../services/secretVault';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Minimal lock / unlock / create / read / edit UI for the encrypted notebook.
 * Secret plaintext is kept only in this component's local state while unlocked;
 * it is cleared immediately when the vault locks (including auto-lock).
 */
export function SecretVaultPanel({
  vault,
  safeMode = false,
  onEnterSafeMode,
  onExitSafeMode,
}: {
  vault: SecretVault;
  safeMode?: boolean;
  onEnterSafeMode?: () => void;
  onExitSafeMode?: () => void;
}) {
  const state = useSyncExternalStore(vault.subscribe, vault.getState);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<SecretNote[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const blocked = vault.hasLegacyPlugins();

  const refresh = useCallback(async () => {
    const list = await vault.listNotes();
    if (vault.getState().status !== 'unlocked') return;
    setNotes(list);
    if (selectedId && !list.some((note) => note.id === selectedId)) setSelectedId(null);
  }, [vault, selectedId]);

  useEffect(() => {
    if (state.status !== 'unlocked') {
      setNotes([]);
      setSelectedId(null);
      setTitle('');
      setContent('');
      return;
    }
    void refresh().catch((err) => {
      if (vault.getState().status === 'unlocked') setError(messageOf(err));
    });
  }, [state.status, refresh]);

  const create = async () => {
    if (password !== repeat) {
      setError('Пароли не совпадают');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await vault.createVault(password);
      setPassword('');
      setRepeat('');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  const unlock = async () => {
    setBusy(true);
    setError(null);
    try {
      await vault.unlock(password);
      setPassword('');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  const startNew = () => {
    setSelectedId(null);
    setTitle('');
    setContent('');
    setError(null);
  };

  const select = (id: string) => {
    const note = notes.find((item) => item.id === id);
    if (!note) return;
    setSelectedId(id);
    setTitle(note.title);
    setContent(note.content);
    setError(null);
    vault.touch();
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const saved = selectedId
        ? await vault.updateNote(selectedId, { title, content })
        : await vault.createNote({ title, content });
      setSelectedId(saved.id);
      await refresh();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!selectedId) return;
    setBusy(true);
    setError(null);
    try {
      await vault.deleteNote(selectedId);
      setSelectedId(null);
      setTitle('');
      setContent('');
      await refresh();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  const lock = () => {
    vault.lock();
    setError(null);
    setPassword('');
    setRepeat('');
  };

  return (
    <div className="secret-panel" onPointerDown={() => vault.touch()} onKeyDown={() => vault.touch()}>
      {!safeMode && blocked && (
        <div className="secret-safe" role="alert">
          <p className="sheet-text secret-error">
            Секретный режим недоступен, пока установлены плагины: legacy-плагины работают в том же origin и могут читать открытые данные.
          </p>
          {onEnterSafeMode && (
            <button type="button" className="lava-button lava-button--danger" onClick={onEnterSafeMode}>
              Отключить плагины и открыть сейф
            </button>
          )}
        </div>
      )}
      {safeMode && (
        <div className="secret-safe">
          <p className="sheet-text">
            Безопасный режим: плагины не загружены и не выполняются. Сейф останется доступен без них до выхода; выход перезагрузит приложение и заблокирует сейф.
          </p>
          {onExitSafeMode && (
            <button type="button" className="lava-button lava-button--ghost lava-button--small" onClick={onExitSafeMode}>
              Выйти из безопасного режима
            </button>
          )}
        </div>
      )}
      {state.error && <p className="sheet-text secret-error" role="alert">{state.error}</p>}
      {error && <p className="sheet-text secret-error" role="alert">{error}</p>}

      {state.status === 'initializing' && <p className="sheet-text">Проверяем защищённое хранилище…</p>}
      {state.status === 'error' && <p className="sheet-text">Секретный режим закрыт: шифрование недоступно или данные повреждены.</p>}

      {state.status === 'uninitialized' && (
        <>
          <p className="sheet-text">
            Секретные заметки шифруются паролем и хранятся отдельно от обычных. Пароль нигде не сохраняется; восстановить его или прочитать заметки без него нельзя.
          </p>
          <input
            className="secret-input"
            type="password"
            autoComplete="new-password"
            placeholder="Пароль (минимум 8 символов)"
            value={password}
            disabled={busy}
            onChange={(event) => setPassword(event.target.value)}
          />
          <input
            className="secret-input"
            type="password"
            autoComplete="new-password"
            placeholder="Повторите пароль"
            value={repeat}
            disabled={busy}
            onChange={(event) => setRepeat(event.target.value)}
          />
          <button type="button" className="lava-button lava-button--danger" disabled={busy || blocked || !password} onClick={() => void create()}>
            Создать секретное хранилище
          </button>
        </>
      )}

      {state.status === 'locked' && (
        <>
          <p className="sheet-text">Хранилище заблокировано. Содержимое недоступно без пароля; после перезагрузки или ухода вкладки в фон его нужно вводить заново.</p>
          <input
            className="secret-input"
            type="password"
            autoComplete="current-password"
            placeholder="Пароль"
            value={password}
            disabled={busy}
            onChange={(event) => setPassword(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && !busy && password) void unlock(); }}
          />
          <button type="button" className="lava-button lava-button--danger" disabled={busy || blocked || !password} onClick={() => void unlock()}>
            {busy ? 'Открываем…' : 'Открыть секретные заметки'}
          </button>
        </>
      )}

      {state.status === 'unlocked' && (
        <>
          <div className="secret-actions">
            <button type="button" className="lava-button lava-button--ghost lava-button--small" onClick={startNew}>Новая заметка</button>
            <button type="button" className="lava-button lava-button--ghost lava-button--small" onClick={lock}>Заблокировать</button>
          </div>
          {notes.length === 0 ? (
            <p className="sheet-text">Секретных заметок пока нет.</p>
          ) : (
            <div className="secret-note-list">
              {notes.map((note) => (
                <button
                  key={note.id}
                  type="button"
                  className={`sheet-action${note.id === selectedId ? ' is-selected' : ''}`}
                  onClick={() => select(note.id)}
                >
                  <span>{note.title || 'Без названия'}</span>
                </button>
              ))}
            </div>
          )}
          <input
            className="secret-input"
            type="text"
            placeholder="Заголовок"
            value={title}
            disabled={busy}
            onChange={(event) => setTitle(event.target.value)}
          />
          <textarea
            className="secret-input secret-textarea"
            placeholder="Содержимое"
            value={content}
            disabled={busy}
            rows={10}
            onChange={(event) => setContent(event.target.value)}
          />
          <div className="secret-actions">
            <button type="button" className="lava-button lava-button--danger" disabled={busy} onClick={() => void save()}>Сохранить</button>
            {selectedId && (
              <button type="button" className="lava-button lava-button--ghost lava-button--small" disabled={busy} onClick={() => void remove()}>Удалить</button>
            )}
          </div>
          <p className="sheet-text">Автоблокировка: после бездействия, при уходе вкладки в фон и перезагрузке. Заметки не попадают в обычный поиск, граф, превью и экспорт.</p>
        </>
      )}
    </div>
  );
}

import * as UI from '../appSupport';
import type { ThemeMode } from '../appSupport';
import { APP_VERSION } from '../core/version';
import { SecretVaultPanel } from './SecretVaultPanel';

function PluginCatalogSheet({ vm }: { vm: any }) {
  const { Icon } = UI;
  const { pluginCatalog, pluginCatalogLoading, pluginCatalogError, loadPluginCatalog, pluginState, busy, installCatalogPlugin, openPluginView, plugins, togglePlugin, uninstallPlugin } = vm;
  const entries = pluginCatalog;
  const statuses = pluginState.statuses;
  const catalogTitle = 'Каталог';
  const installedTitle = 'Установленные плагины';
  const emptyCatalog = 'В каталоге пока нет плагинов.';
  const emptyInstalled = 'Плагинов пока нет. Устанавливай проверенные плагины из каталога выше.';
  const hint = 'Плагин работает с заметками внутри Lava. Устанавливай плагины из каталога: это код, который получает доступ к хранилищу.';

  return (
    <>
      <div className="plugin-catalog" aria-label={catalogTitle}>
        <div className="panel-header">{catalogTitle}</div>
        {pluginCatalogLoading && <p className="sheet-text">Загрузка каталога…</p>}
        {pluginCatalogError && (
          <p className="sheet-text">
            Каталог недоступен: {pluginCatalogError}.{' '}
            <button type="button" className="plugin-catalog__retry" onClick={() => void loadPluginCatalog()}>Повторить</button>
          </p>
        )}
        {!pluginCatalogLoading && !pluginCatalogError && entries.length === 0 && (
          <p className="sheet-text">{emptyCatalog}</p>
        )}
        {entries.map((entry: any) => {
          const pricing = entry.pricing ?? 'free';
          const installedStatus = pluginState.statuses.find((status: any) => status.id === entry.id);
          const installed = Boolean(installedStatus);
          const needsUpdate = Boolean(installedStatus && installedStatus.version !== entry.version);
          const priceLabel = pricing === 'paid' ? 'Платно' : pricing === 'optional' ? 'Есть платные функции' : 'Бесплатно';
          const locked = pricing !== 'free' || entry.available === false;
          return (
            <div key={entry.id} className="plugin-catalog-row" data-catalog-plugin={entry.id}>
              {entry.screenshot && (
                <img
                  className="plugin-catalog-row__bg"
                  src={new URL(entry.screenshot, document.baseURI).toString()}
                  alt=""
                  loading="lazy"
                  onError={(event) => { event.currentTarget.style.display = 'none'; }}
                />
              )}
              <div className="plugin-catalog-row__shade" aria-hidden="true" />
              <div className="plugin-catalog-row__content">
                <div className="plugin-row__head">
                  <strong>{entry.name}</strong>
                  <span className="plugin-price" data-pricing={pricing}>{priceLabel}</span>
                </div>
                {entry.description && <p className="plugin-row__desc">{entry.description}</p>}
                <div className="plugin-catalog-row__stats">
                  <span>★ {entry.stars ?? 0}</span>
                  <span>{entry.installs ?? 0} установок</span>
                  <span>v{entry.version}</span>
                </div>
                <div className="plugin-row__actions">
                  {installed && !needsUpdate ? (
                    <span className="plugin-catalog__state">Установлен</span>
                  ) : locked ? (
                    <button type="button" className="lava-button lava-button--small" disabled>
                      {pricing === 'paid' && entry.available === false ? 'Скоро в продаже' : 'Пока недоступно'}
                    </button>
                  ) : (
                    <button type="button" className="lava-button lava-button--small" disabled={busy} onClick={() => void installCatalogPlugin(entry)}>
                      {installed ? 'Обновить' : 'Установить'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="panel-header">{installedTitle}</div>
      {statuses.length === 0 ? (
        <p className="sheet-text">{emptyInstalled}</p>
      ) : (
        statuses.map((status: any) => {
          const views = pluginState.views.filter((view: any) => view.id.startsWith(`${status.id}:`));
          const commands = pluginState.commands.filter((command: any) => command.id.startsWith(`${status.id}:`));
          const stateLabel =
            status.state === 'loaded'
              ? 'работает'
              : status.state === 'error'
                ? 'ошибка'
                : status.state === 'invalid'
                  ? 'некорректный'
                  : 'выключен';
          return (
            <div key={status.id} className="plugin-row">
              <div className="plugin-row__head">
                <strong>{status.name}</strong>
                <span>v{status.version} · {stateLabel}</span>
              </div>
              {status.description && <p className="plugin-row__desc">{status.description}</p>}
              {status.error && <p className="plugin-row__error">{status.error}</p>}
              <div className="plugin-row__actions">
                <button
                  type="button"
                  className="lava-button lava-button--small"
                  disabled={busy}
                  onClick={() => void togglePlugin(status.id, !status.enabled)}
                >
                  {status.enabled ? 'Отключить' : 'Включить'}
                </button>
                <button
                  type="button"
                  className="lava-button lava-button--ghost lava-button--small"
                  disabled={busy}
                  onClick={() => void uninstallPlugin(status.id)}
                >
                  Удалить
                </button>
              </div>
              {status.enabled && views.length > 0 && (
                <div className="plugin-row__links">
                  {views.map((view: any) => (
                    <button
                      key={view.id}
                      type="button"
                      className="plugin-link"
                      onClick={() => openPluginView(view.id)}
                    >
                      <Icon name="sliders" size={16} />
                      <span>{view.name}</span>
                    </button>
                  ))}
                </div>
              )}
              {status.enabled && commands.length > 0 && (
                <div className="plugin-row__links">
                  {commands.map((command: any) => (
                    <button
                      key={command.id}
                      type="button"
                      className="plugin-link"
                      onClick={() => void plugins.runCommand(command.id)}
                    >
                      <Icon name="menu" size={16} />
                      <span>{command.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })
      )}
      <p className="sheet-hint">{hint}</p>
    </>
  );
}

// Drawers/sheets UI extracted from App to keep the core component under the 3k-line audit threshold.
// vm is the slice of App state/handlers these sheets need.
export function AppSheets({ vm }: { vm: any }) {
  const { Icon, plural, ACCENTS } = UI;
  const { homeViewId, setHomeViewId, accent, accentInfo, activeNote, activeTabId, addProperty, backlinkNotes, bookmarks, busy, closeSheet, closeTab, cssSnippets, deleteActive, drawerMode, editorFontSize, exportVault, focusTitleForRename, folders, graphCount, graphLinks, handleSnippetFiles, importVault, inactiveTabs, linkByTags, mergeInto, moveActive, moveFolder, noteWord, openNewTab, openNote, orderedNotes, pinned, pluginState, propertyKey, propertyValue, removeCssSnippet, searchOverlayOpen, setAccent, setDrawerMode, setDrawerQuery, setEditorFontSize, setLinkByTags, setMoveFolder, setPropertyKey, setPropertyValue, setSelectedTag, setSheet, setShowProperties, setShowUnresolved, setThemeMode, sheet, sheetTitleText, showProperties, showUnresolved, store, switchTab, themeLabel, themeMode, toggleBookmark, toggleCssSnippet, togglePin, toggleView, vaultState, view, secretVault, safeMode, enterSafeMode, exitSafeMode } = vm;
  return (
    <>
            {sheet && !searchOverlayOpen && (
              <div className="lava-layer sheet-layer">
                <button type="button" className="lava-scrim" aria-label="Закрыть" onClick={closeSheet} />
                <section
                    className={`lava-sheet${sheet === 'settings' || sheet === 'appearance' || sheet === 'snippets' || sheet === 'editor' || sheet === 'vault' || sheet === 'about' || sheet === 'graph-settings' || sheet === 'plugins' || sheet === 'home' || sheet === 'secrets' ? ' lava-sheet--settings' : ''}${sheet === 'note' ? ' lava-sheet--menu' : ''}`}
                  role="dialog"
                  aria-modal="true"
                  aria-label={sheetTitleText}
                >
                  <div className="sheet-grip" aria-hidden="true" />
                  <header className="sheet-head">
                    {(sheet === 'settings' || sheet === 'appearance' || sheet === 'snippets' || sheet === 'editor' || sheet === 'vault' || sheet === 'about' || sheet === 'graph-settings' || sheet === 'plugins' || sheet === 'home' || sheet === 'secrets') && (
                      <button type="button" className="sheet-back" aria-label="Назад" onClick={() => (sheet === 'settings' ? closeSheet() : setSheet('settings'))}>
                        <Icon name="back" size={22} />
                      </button>
                    )}
                    <h2>{sheetTitleText}</h2>
                    <button type="button" className="icon-button" aria-label="Закрыть" onClick={closeSheet}>
                      <Icon name="close" size={22} />
                    </button>
                  </header>
      
                  <div className="sheet-body">
              {sheet === 'note' && activeNote && (
                      <div className="sheet-list">
                        <button type="button" className="sheet-action" onClick={() => void toggleView()}>
                          <Icon name={view === 'edit' ? 'book' : 'pen'} size={20} />
                          <span>{view === 'edit' ? 'Режим чтения' : 'Режим редактирования'}</span>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => togglePin(activeNote.path)}>
                          <Icon name="pin" size={20} />
                          <span>{pinned.includes(activeNote.path) ? 'Открепить' : 'Закрепить сверху'}</span>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => toggleBookmark(activeNote.path)}>
                          <Icon name="bookmark" size={20} />
                          <span>{bookmarks.includes(activeNote.path) ? 'Убрать из закладок' : 'Добавить в закладки'}</span>
                        </button>
                        <button type="button" className="sheet-action" onClick={focusTitleForRename}>
                          <Icon name="pen" size={20} />
                          <span>Переименовать</span>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => setSheet('backlinks')}>
                          <Icon name="link" size={20} />
                          <span>Обратные ссылки</span>
                          <span className="sheet-action__badge">{backlinkNotes.length}</span>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => setSheet('move')}>
                          <Icon name="file" size={20} />
                          <span>Переместить в папку…</span>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => setSheet('merge')}>
                          <Icon name="link" size={20} />
                          <span>Слить с другой заметкой…</span>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => setSheet('property')}>
                          <Icon name="plus" size={20} />
                          <span>Добавить свойство…</span>
                        </button>
                        <button
                          type="button"
                          className="sheet-action sheet-action--danger"
                          onClick={() => setSheet('delete')}
                        >
                          <Icon name="trash" size={20} />
                          <span>Удалить запись</span>
                        </button>
                      </div>
                    )}
      
      {sheet === 'plugins' && <PluginCatalogSheet vm={vm} />}
      {sheet === 'secrets' && secretVault && (
        <SecretVaultPanel
          vault={secretVault}
          safeMode={safeMode}
          onEnterSafeMode={enterSafeMode}
          onExitSafeMode={exitSafeMode}
        />
      )}
      
                    {sheet === 'delete' && activeNote && (
                      <>
                        <p className="sheet-text">
                          Удалить «{activeNote.title}»? Файл исчезнет из хранилища. Отменить удаление внутри Lava будет нельзя.
                        </p>
                        <div className="sheet-buttons">
                          <button type="button" className="lava-button lava-button--ghost" onClick={() => setSheet('note')}>
                            Отмена
                          </button>
                          <button
                            type="button"
                            className="lava-button lava-button--danger"
                            onClick={() => void deleteActive()}
                          >
                            Удалить навсегда
                          </button>
                        </div>
                      </>
                    )}
      
                    {sheet === 'backlinks' && activeNote && (
                      <>
                        {backlinkNotes.length > 0 ? (
                          <div className="sheet-list">
                            {backlinkNotes.map((note: any) => (
                              <button key={note.path} type="button" className="sheet-action" onClick={() => openNote(note.path)}>
                                <Icon name="file" size={20} />
                                <span>{note.title}</span>
                              </button>
                            ))}
                          </div>
                        ) : (
                          <p className="sheet-text">На эту заметку пока никто не ссылается. Добавь [[ссылку]] в другую запись — она появится здесь.</p>
                        )}
                      </>
                    )}
      
                    {sheet === 'tabs' && (
                      <>
                        <div className="sheet-list">
                          <div className="tab-row is-current">
                            <button type="button" className="tab-main" onClick={() => switchTab(activeTabId)}>
                              <Icon name="file" size={19} />
                              <span>{activeNote ? activeNote.title : 'Нет открытой записи'}</span>
                            </button>
                            <button type="button" className="tab-close" aria-label="Закрыть вкладку" onClick={() => closeTab(activeTabId)}>
                              <Icon name="close" size={18} />
                            </button>
                          </div>
                          {inactiveTabs.map((tab: any) => {
                            const note = tab.path ? store.getNote(tab.path) : undefined;
                            return (
                              <div key={tab.id} className="tab-row">
                                <button type="button" className="tab-main" onClick={() => switchTab(tab.id)}>
                                  <Icon name="file" size={19} />
                                  <span>{note ? note.title : 'Нет заметки'}</span>
                                </button>
                                <button type="button" className="tab-close" aria-label="Закрыть вкладку" onClick={() => closeTab(tab.id)}>
                                  <Icon name="close" size={18} />
                                </button>
                              </div>
                            );
                          })}
                          <button type="button" className="sheet-action" onClick={openNewTab}>
                            <Icon name="plus" size={20} />
                            <span>Новая вкладка</span>
                          </button>
                        </div>
                        <p className="sheet-hint">Новая вкладка открывает текущую заметку в отдельной области со своей историей. Вкладки живут до перезагрузки страницы.</p>
                      </>
                    )}
      
                    {sheet === 'modes' && (
                      <div className="sheet-list">
                        <button
                          type="button"
                          className="sheet-action"
                          onClick={() => {
                            setDrawerMode('files');
                            setDrawerQuery('');
                            setSelectedTag(null);
                            setSheet(null);
                          }}
                        >
                          <Icon name="file" size={20} />
                          <span>Записи</span>
                          {drawerMode === 'files' && <Icon name="check" size={19} />}
                        </button>
                        <button
                          type="button"
                          className="sheet-action"
                          onClick={() => {
                            setDrawerMode('search');
                            setDrawerQuery('');
                            setSelectedTag(null);
                            setSheet(null);
                          }}
                        >
                          <Icon name="search" size={20} />
                          <span>Поиск по тексту</span>
                          {drawerMode === 'search' && <Icon name="check" size={19} />}
                        </button>
                        <button
                          type="button"
                          className="sheet-action"
                          onClick={() => {
                            setDrawerMode('bookmarks');
                            setDrawerQuery('');
                            setSelectedTag(null);
                            setSheet(null);
                          }}
                        >
                          <Icon name="bookmark" size={20} />
                          <span>Закладки</span>
                          {drawerMode === 'bookmarks' && <Icon name="check" size={19} />}
                        </button>
                        <button
                          type="button"
                          className="sheet-action"
                          onClick={() => {
                            setDrawerMode('tags');
                            setDrawerQuery('');
                            setSelectedTag(null);
                            setSheet(null);
                          }}
                        >
                          <Icon name="link" size={20} />
                          <span>Теги</span>
                          {drawerMode === 'tags' && <Icon name="check" size={19} />}
                        </button>
                      </div>
                    )}
      
                    {sheet === 'settings' && (
                      <div className="sheet-list">
                        <button type="button" className="sheet-action" onClick={() => setSheet('appearance')}>
                          <Icon name="book" size={20} />
                          <span>Оформление</span>
                          <small>{themeLabel}</small>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => setSheet('snippets')}>
                          <Icon name="book" size={20} />
                          <span>Темы и CSS-сниппеты</span>
                          <small>{cssSnippets.filter((snippet: any) => snippet.enabled).length > 0 ? `${cssSnippets.filter((snippet: any) => snippet.enabled).length} вкл.` : 'CSS'}</small>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => setSheet('editor')}>
                          <Icon name="pen" size={20} />
                          <span>Редактор</span>
                          <small>{editorFontSize} px</small>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => setSheet('vault')}>
                          <Icon name="file" size={20} />
                          <span>Хранилище</span>
                          <small>{vaultState.notes.length} {noteWord}</small>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => setSheet('secrets')}>
                          <Icon name="file" size={20} />
                          <span>Секретные заметки</span>
                          <small>шифрование</small>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => setSheet('graph-settings')}>
                          <Icon name="graph" size={20} />
                          <span>Граф связей</span>
                          <small>{linkByTags ? 'по тегам' : 'по ссылкам'}</small>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => setSheet('home')}>
                          <Icon name="sidebar" size={20} />
                          <span>Home</span>
                          <small>{pluginState.views.length > 0 ? 'есть выбор' : 'пусто'}</small>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => setSheet('plugins')}>
                          <Icon name="sliders" size={20} />
                          <span>Плагины</span>
                          <small>{pluginState.statuses.length} {plural(pluginState.statuses.length, 'плагин', 'плагина', 'плагинов')}</small>
                        </button>
                        <button type="button" className="sheet-action" onClick={() => setSheet('about')}>
                          <Icon name="settings" size={20} />
                          <span>О Lava</span>
                  <small>{APP_VERSION}</small>
                        </button>
                      </div>
                    )}
      
                    {sheet === 'home' && (
                      <div className="sheet-list">
                        <p className="sheet-text">Что показывать в Home под приветствием — в голубой рамке demo-окна.</p>
                        <button type="button" className="sheet-action" aria-pressed={!homeViewId} onClick={() => setHomeViewId('')}>
                          <Icon name="close" size={20} />
                          <span>Ничего — пустое окно</span>
                          {!homeViewId && <Icon name="check" size={18} />}
                        </button>
                        {pluginState.views.map((view: any) => {
                          const pluginId = String(view.id).split(':')[0];
                          const status = pluginState.statuses.find((item: any) => item.id === pluginId);
                          const label = status && status.name !== view.name ? `${status.name} — ${view.name}` : view.name;
                          return (
                            <button key={view.id} type="button" className="sheet-action" aria-pressed={homeViewId === view.id} onClick={() => setHomeViewId(view.id)}>
                              <Icon name="graph" size={20} />
                              <span>{label}</span>
                              {homeViewId === view.id && <Icon name="check" size={18} />}
                            </button>
                          );
                        })}
                        {pluginState.views.length === 0 && <p className="sheet-text">Установленных расширений с экраном пока нет. Установи «Граф» в Плагинах.</p>}
                      </div>
                    )}

                    {sheet === 'appearance' && (
                      <div className="sheet-list">
                        <p className="sheet-text">Основная тема</p>
                        {(
                          [
                            ['system', 'Системная', 'Как в настройках телефона'],
                            ['dark', 'Тёмная', 'Тёмный фон и приглушённые цвета'],
                            ['light', 'Светлая', 'Светлый фон и тёмный текст'],
                          ] as [ThemeMode, string, string][]
                        ).map(([mode, label, hint]) => (
                          <button
                            key={mode}
                            type="button"
                            className="sheet-action sheet-action--choice"
                            aria-pressed={themeMode === mode}
                            onClick={() => setThemeMode(mode)}
                          >
                            <span className="choice-mark">{themeMode === mode ? <Icon name="check" size={18} /> : null}</span>
                            <span>
                              {label}
                              <small>{hint}</small>
                            </span>
                          </button>
                        ))}
                        <p className="sheet-text">Акцентный цвет: {accentInfo.label}</p>
                        <div className="accent-grid">
                          {ACCENTS.map((item: any) => (
                            <button
                              key={item.id}
                              type="button"
                              className="accent-option"
                              aria-label={item.label}
                              aria-pressed={accent === item.id}
                              onClick={() => setAccent(item.id)}
                            >
                              <span className="accent-swatch" style={{ background: item.color }}>
                                {accent === item.id ? <Icon name="check" size={16} /> : null}
                              </span>
                              <span>{item.label}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
      
                    {sheet === 'snippets' && (
                      <div className="sheet-list">
                        <p className="sheet-text">Загрузи .css-файл темы или сниппета. Он меняет публичные токены темы: --color-bg, --color-surface, --color-text, --color-accent, --font-sans и другие из COMPATIBILITY.md. Внутренние классы Lava в контракт темы не входят.</p>
                        <label className="sheet-action sheet-action--file">
                          <Icon name="upload" size={20} />
                          <span>Добавить CSS-файл</span>
                          <small>.css · до 256 КБ · можно несколько</small>
                          <input
                            type="file"
                            accept=".css,text/css"
                            multiple
                            onChange={(event: any) => void handleSnippetFiles(event)}
                          />
                        </label>
                        {cssSnippets.length === 0 && (
                          <p className="sheet-text">Пока нет тем и сниппетов. Файлы хранятся в настройках Lava и работают офлайн.</p>
                        )}
                        {cssSnippets.map((snippet: any) => (
                          <div className="snippet-row" key={snippet.id}>
                            <label className="sheet-action sheet-action--toggle">
                              <Icon name="book" size={20} />
                              <span>{snippet.name}</span>
                              <input
                                type="checkbox"
                                checked={snippet.enabled}
                                onChange={() => toggleCssSnippet(snippet.id)}
                              />
                            </label>
                            <button
                              type="button"
                              className="snippet-delete"
                              aria-label={`Удалить ${snippet.name}`}
                              onClick={() => removeCssSnippet(snippet.id)}
                            >
                              <Icon name="trash" size={18} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
      
                    {sheet === 'editor' && (
                      <div className="sheet-list">
                        <p className="sheet-text">Размер текста в редакторе</p>
                        <div className="segmented" role="group" aria-label="Размер текста">
                          {[16, 18, 20].map((size: any) => (
                            <button
                              key={size}
                              type="button"
                              className={`segment${editorFontSize === size ? ' is-active' : ''}`}
                              aria-pressed={editorFontSize === size}
                              onClick={() => setEditorFontSize(size)}
                            >
                              {size} px
                            </button>
                          ))}
                        </div>
                        <label className="sheet-action sheet-action--toggle">
                          <Icon name="file" size={20} />
                          <span>Показывать свойства заметки</span>
                          <input
                            type="checkbox"
                            checked={showProperties}
                            onChange={(event: any) => setShowProperties(event.target.checked)}
                          />
                        </label>
                      </div>
                    )}
      
                    {sheet === 'move' && activeNote && (
                      <>
                        <p className="sheet-text">Куда переместить «{activeNote.title}»</p>
                        <label className="sheet-field">
                          <span>Папка</span>
                          <input
                            value={moveFolder}
                            placeholder="Корень или папка/подпапка"
                            aria-label="Папка для заметки"
                            onChange={(event: any) => setMoveFolder(event.target.value)}
                          />
                        </label>
                        {folders.length > 0 && (
                          <div className="folder-chips">
                            {folders.map((folder: any) => (
                              <button
                                key={folder}
                                type="button"
                                className={`folder-chip${moveFolder === folder ? ' is-active' : ''}`}
                                onClick={() => setMoveFolder(folder)}
                              >
                                {folder}
                              </button>
                            ))}
                          </div>
                        )}
                        <div className="sheet-buttons">
                          <button type="button" className="lava-button lava-button--ghost" onClick={() => setSheet('note')}>
                            Отмена
                          </button>
                          <button type="button" className="lava-button" onClick={() => void moveActive()}>
                            Переместить
                          </button>
                        </div>
                      </>
                    )}
      
                    {sheet === 'merge' && activeNote && (
                      <>
                        <p className="sheet-text">
                          Содержимое «{activeNote.title}» добавится в конец выбранной заметки. Текущая заметка будет удалена.
                        </p>
                        {orderedNotes.some((note: any) => note.path !== activeNote.path) ? (
                          <div className="sheet-list">
                            {orderedNotes
                              .filter((note: any) => note.path !== activeNote.path)
                              .map((note: any) => (
                                <button
                                  key={note.path}
                                  type="button"
                                  className="sheet-action"
                                  onClick={() => void mergeInto(note.path)}
                                >
                                  <Icon name="file" size={20} />
                                  <span>{note.title}</span>
                                </button>
                              ))}
                          </div>
                        ) : (
                          <p className="sheet-hint">Других заметок пока нет.</p>
                        )}
                        <div className="sheet-buttons">
                          <button type="button" className="lava-button lava-button--ghost" onClick={() => setSheet('note')}>
                            Закрыть
                          </button>
                        </div>
                      </>
                    )}
      
                    {sheet === 'property' && activeNote && (
                      <>
                        <label className="sheet-field">
                          <span>Название</span>
                          <input
                            value={propertyKey}
                            placeholder="например, автор"
                            aria-label="Название свойства"
                            onChange={(event: any) => setPropertyKey(event.target.value)}
                          />
                        </label>
                        <label className="sheet-field">
                          <span>Значение</span>
                          <input
                            value={propertyValue}
                            placeholder="например, Андрей"
                            aria-label="Значение свойства"
                            onChange={(event: any) => setPropertyValue(event.target.value)}
                          />
                        </label>
                        <p className="sheet-hint">Если свойство с таким названием уже есть, значение заменится.</p>
                        <div className="sheet-buttons">
                          <button type="button" className="lava-button lava-button--ghost" onClick={() => setSheet('note')}>
                            Отмена
                          </button>
                          <button type="button" className="lava-button" onClick={() => void addProperty()}>
                            Добавить
                          </button>
                        </div>
                      </>
                    )}
      
                    {sheet === 'vault' && (
                      <>
                        <dl className="vault-stats">
                          <div>
                            <dt>Хранилище</dt>
                            <dd>{vaultState.vaultName}</dd>
                          </div>
                          <div>
                            <dt>Заметок</dt>
                            <dd>{vaultState.notes.length}</dd>
                          </div>
                          <div>
                            <dt>Хранение</dt>
                            <dd>IndexedDB · только этот браузер</dd>
                          </div>
                        </dl>
                        <div className="sheet-list">
                          <button type="button" className="sheet-action" onClick={() => void exportVault()} disabled={busy}>
                            <Icon name="download" size={20} />
                            <span>Экспортировать .zip</span>
                            <small>Markdown-файлы</small>
                          </button>
                          <label className="sheet-action sheet-action--file">
                            <Icon name="upload" size={20} />
                            <span>Импортировать .zip</span>
                            <small>Добавить заметки</small>
                            <input
                              type="file"
                              accept=".zip,application/zip"
                              disabled={busy}
                              onChange={(event: any) => {
                                const file = event.target.files?.[0];
                                if (file) void importVault(file);
                                event.target.value = '';
                              }}
                            />
                          </label>
                        </div>
                      </>
                    )}
      
                    {sheet === 'about' && (
                      <div className="about-card">
                        <div className="lava-boot__mark" aria-hidden="true">L</div>
                  <p className="about-card__name">Lava <span>{APP_VERSION}</span></p>
                        <p>Локальные заметки в браузере. Markdown, ссылки, граф и поиск.</p>
                        <p className="sheet-hint">Движок создан на базе open-obsidian (MIT). Мобильный интерфейс и бренд Lava — собственные.</p>
                      </div>
                    )}
      
                    {sheet === 'graph-settings' && (
                      <>
                        <div className="sheet-list">
                          <label className="sheet-action sheet-action--toggle">
                            <Icon name="link" size={20} />
                            <span>Связывать заметки по тегам</span>
                            <input
                              type="checkbox"
                              checked={linkByTags}
                              onChange={(event: any) => setLinkByTags(event.target.checked)}
                            />
                          </label>
                          <label className="sheet-action sheet-action--toggle">
                            <Icon name="graph" size={20} />
                            <span>Показывать несвязанные ссылки</span>
                            <input
                              type="checkbox"
                              checked={showUnresolved}
                              onChange={(event: any) => setShowUnresolved(event.target.checked)}
                            />
                          </label>
                        </div>
                        <p className="sheet-text">
                          В графе {graphCount} {plural(graphCount, 'заметка', 'заметки', 'заметок')} и {graphLinks}{' '}
                          {plural(graphLinks, 'связь', 'связи', 'связей')}.
                          Масштаб меняется колесом или жестом, узлы можно перетаскивать.
                        </p>
                      </>
                    )}
                  </div>
                </section>
              </div>
            )}
    </>
  );
}

/**
 * The editor's one dropdown: a WAI-ARIA select-only combobox.
 *
 * Focus stays on the trigger (role="combobox") the whole time; the open menu is
 * a listbox it points into with aria-activedescendant, so there is no focus to
 * return on close. Keys follow the APG pattern — see selectLogic.ts, which
 * holds the logic and its tests.
 *
 * The menu is portalled to <body> and positioned in fixed coordinates, so the
 * panel's scroll container cannot clip it; it flips above the trigger near the
 * viewport bottom and scales in from the trigger's edge.
 *
 * On a coarse pointer (phones, tablets) it renders a styled native <select>
 * instead: the platform picker — wheel or bottom sheet — is larger, scrolls
 * with momentum and is what touch users expect (Jakob's law). A custom menu
 * adds nothing there.
 *
 * This is editor chrome: nothing here can reach the video.
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons';
import {
  TYPEAHEAD_RESET_MS,
  clampLeft,
  isTypeaheadKey,
  openingActive,
  placeMenu,
  selectKey,
  typeaheadMatch,
} from './selectLogic';

export interface SelectOption<V extends string | number> {
  value: V;
  label: string;
  /** A second, muted line in the menu: what choosing this does. */
  hint?: string;
  disabled?: boolean;
}

export interface SelectProps<V extends string | number> {
  value: V;
  options: readonly SelectOption<V>[];
  onChange: (value: V) => void;
  size?: 'md' | 'sm';
  disabled?: boolean;
  className?: string;
  title?: string;
  /** Override what the closed trigger shows; defaults to the option's label. */
  renderValue?: (option: SelectOption<V> | undefined) => ReactNode;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}

type Phase = 'closed' | 'open' | 'closing';

interface MenuPos {
  style: CSSProperties;
  side: 'below' | 'above';
}

const COARSE = '(pointer: coarse)';
const subscribeCoarse = (cb: () => void) => {
  const mq = globalThis.matchMedia?.(COARSE);
  mq?.addEventListener('change', cb);
  return () => mq?.removeEventListener('change', cb);
};
const getCoarse = () => globalThis.matchMedia?.(COARSE).matches ?? false;

/** Whether the primary pointer is a finger; such devices get the native picker. */
function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribeCoarse, getCoarse, () => false);
}

/** A px token from styles.css, so geometry is defined once. */
function pxToken(name: string, fallback: number): number {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
  return Number.isFinite(v) ? v : fallback;
}

export function Select<V extends string | number>(props: SelectProps<V>) {
  const coarse = useCoarsePointer();
  return coarse ? <NativeSelect {...props} /> : <ListboxSelect {...props} />;
}

function NativeSelect<V extends string | number>({
  value,
  options,
  onChange,
  size = 'md',
  disabled,
  className,
  title,
  ...aria
}: SelectProps<V>) {
  return (
    <select
      className={['fv-select', size === 'sm' && 'fv-select-sm', className].filter(Boolean).join(' ')}
      value={String(value)}
      disabled={disabled}
      title={title}
      {...aria}
      onChange={(e) => {
        const next = options.find((o) => String(o.value) === e.target.value);
        if (next) onChange(next.value);
      }}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function ListboxSelect<V extends string | number>({
  value,
  options,
  onChange,
  size = 'md',
  disabled,
  className,
  title,
  renderValue,
  ...aria
}: SelectProps<V>) {
  const base = useId();
  const listId = `${base}-list`;
  const optId = (i: number) => `${base}-opt-${i}`;

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const typeahead = useRef({ query: '', at: -Infinity });

  const [phase, setPhase] = useState<Phase>('closed');
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<MenuPos | null>(null);

  const selected = options.findIndex((o) => o.value === value);
  const disabledFlags = options.map((o) => !!o.disabled);
  const isOpen = phase === 'open';

  const openAt = (i: number) => {
    setActive(i);
    setPhase('open');
  };
  const close = useCallback(() => setPhase((p) => (p === 'open' ? 'closing' : p)), []);
  const commit = (i: number) => {
    const o = options[i];
    if (o && !o.disabled && o.value !== value) onChange(o.value);
    close();
  };

  // Place the menu before paint: below the trigger, or above it near the viewport bottom.
  const place = useCallback(() => {
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;
    const r = trigger.getBoundingClientRect();
    const gap = pxToken('--sp-1', 4);
    const margin = pxToken('--sp-2', 8);
    const p = placeMenu(r, window.innerHeight, menu.scrollHeight, {
      gap,
      margin,
      maxH: pxToken('--menu-max-h', 280),
    });
    const width = Math.max(menu.offsetWidth, r.width);
    const left = clampLeft(r.left, width, window.innerWidth, margin);
    const originX = Math.round(r.left + r.width / 2 - left);
    setPos({
      side: p.side,
      style: {
        left,
        minWidth: r.width,
        maxHeight: p.maxHeight,
        ...(p.side === 'below' ? { top: p.offset } : { bottom: p.offset }),
        transformOrigin: `${originX}px ${p.side === 'below' ? 'top' : 'bottom'}`,
      },
    });
  }, []);

  const mounted = phase !== 'closed';
  useLayoutEffect(() => {
    if (isOpen) place();
  }, [isOpen, place]);

  // Follow the trigger while the panel scrolls or the window resizes.
  useEffect(() => {
    if (!isOpen) return;
    let frame = 0;
    const onMove = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!triggerRef.current?.contains(t) && !menuRef.current?.contains(t)) close();
    };
    window.addEventListener('scroll', onMove, { capture: true, passive: true });
    window.addEventListener('resize', onMove);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onMove, { capture: true });
      window.removeEventListener('resize', onMove);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [isOpen, place, close]);

  // Unmount once the exit transition ends; at once if there is none to wait for.
  useEffect(() => {
    if (phase !== 'closing') return;
    const frame = requestAnimationFrame(() => {
      if (!menuRef.current || menuRef.current.getAnimations().length === 0) setPhase('closed');
    });
    return () => cancelAnimationFrame(frame);
  }, [phase]);

  // Keep the active option in view inside the menu's own scroll.
  useEffect(() => {
    const menu = menuRef.current;
    const row = isOpen && active >= 0 ? menu?.children[active] : null;
    if (!menu || !(row instanceof HTMLElement)) return;
    if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight;
    }
  }, [active, isOpen, pos]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const ta = typeahead.current;
    const typing = e.timeStamp - ta.at < TYPEAHEAD_RESET_MS && ta.query !== '';
    if (isTypeaheadKey(e.key, e) && (e.key !== ' ' || typing)) {
      e.preventDefault();
      ta.query = (typing ? ta.query : '') + e.key;
      ta.at = e.timeStamp;
      const from = isOpen ? active : selected;
      const hit = typeaheadMatch(
        options.map((o) => o.label),
        disabledFlags,
        ta.query,
        from,
      );
      if (hit !== null) openAt(hit);
      return;
    }

    const r = selectKey(e.key, { open: isOpen, active, selected, disabled: disabledFlags }, e.altKey);
    switch (r.kind) {
      case 'open':
      case 'move':
        e.preventDefault();
        openAt(r.active);
        break;
      case 'commit':
        e.preventDefault();
        commit(r.active);
        break;
      case 'tab':
        commit(r.active); // no preventDefault: focus moves on
        break;
      case 'close':
        e.preventDefault();
        close();
        break;
    }
  };

  const current = options[selected];
  const sm = size === 'sm';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={listId}
        aria-activedescendant={isOpen && active >= 0 ? optId(active) : undefined}
        {...aria}
        title={title}
        disabled={disabled}
        className={['fv-select fv-select-trigger', sm && 'fv-select-sm', className].filter(Boolean).join(' ')}
        onClick={() => {
          if (isOpen) close();
          else {
            triggerRef.current?.focus(); // Safari does not focus buttons on click
            openAt(openingActive(selected, disabledFlags));
          }
        }}
        onKeyDown={onKeyDown}
        onBlur={close}
      >
        <span className="fv-select-value">{renderValue ? renderValue(current) : (current?.label ?? '')}</span>
        <Icon name="chevron" className="fv-select-chevron" />
      </button>

      {mounted &&
        createPortal(
          <div
            ref={menuRef}
            id={listId}
            role="listbox"
            tabIndex={-1}
            aria-labelledby={aria['aria-labelledby']}
            aria-label={aria['aria-labelledby'] ? undefined : aria['aria-label']}
            className={sm ? 'fv-menu fv-menu-sm' : 'fv-menu'}
            data-state={isOpen ? 'open' : 'closing'}
            data-side={pos?.side}
            style={pos ? pos.style : { visibility: 'hidden', top: 0, left: 0 }}
            // Keep focus on the trigger when a row is pressed.
            onMouseDown={(e) => e.preventDefault()}
            onTransitionEnd={(e) => {
              if (e.target === e.currentTarget && e.propertyName === 'opacity' && phase === 'closing') {
                setPhase('closed');
              }
            }}
          >
            {options.map((o, i) => (
              <div
                key={String(o.value)}
                id={optId(i)}
                role="option"
                aria-selected={i === selected}
                aria-disabled={o.disabled || undefined}
                className="fv-option"
                data-active={i === active || undefined}
                onPointerMove={() => {
                  if (!o.disabled && i !== active && isOpen) setActive(i);
                }}
                onClick={() => {
                  if (!o.disabled && isOpen) commit(i);
                }}
              >
                <span className="fv-option-text">
                  <span className="fv-option-label">{o.label}</span>
                  {o.hint && <span className="fv-option-hint">{o.hint}</span>}
                </span>
                <Icon name="check" className="fv-option-check" />
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

/** A labelled select in the panel's field layout: label above, control below. */
export function SelectField<V extends string | number>({
  label,
  ...props
}: Omit<SelectProps<V>, 'aria-label' | 'aria-labelledby'> & { label: ReactNode }) {
  const id = useId();
  return (
    <div className="fv-field">
      <span id={id}>{label}</span>
      <Select {...props} aria-labelledby={id} />
    </div>
  );
}

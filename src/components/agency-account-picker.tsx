'use client';

import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { useI18n } from '@/components/locale-provider';
import { accountTitle, filterOrganizations, filterPeople, type AgencyOrganization, type AgencyPerson } from '@/lib/agency';

const shownLimit = 50;

const personLine = (person: AgencyPerson) => (person.name ? `${person.name} · ${person.email}` : person.email);

/** The studio name, when the title shows project names instead, and the members' emails. */
function AccountDetails({ org }: { org: AgencyOrganization }) {
  const { t } = useI18n();
  const parts = [org.projectNames?.length ? t('admin.agency.account.studio', { name: org.name }) : '', (org.people ?? []).map(personLine).join(', ')].filter(Boolean);
  return parts.length ? <small>{parts.join(' · ')}</small> : null;
}

/**
 * The «Аккаунт в PopLab» field of the deal form. Each row shows the studio's project names first, since the team names
 * projects after the client, then the studio and its members. The team searches by any of these or by the client name
 * of an earlier deal, and picks a studio; the form sends its id as organizationId. Users who have no
 * studio are shown apart and cannot be picked, because a deal links to a studio.
 */
export function AccountPicker({ organizations, withoutStudio, defaultValue }: {
  organizations: AgencyOrganization[]; withoutStudio: AgencyPerson[]; defaultValue: string | null;
}) {
  const { t } = useI18n();
  const id = useId();
  const listId = `${id}-list`;
  const [selectedId, setSelectedId] = useState(defaultValue ?? '');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const selected = organizations.find(org => org.id === selectedId) ?? null;
  const matches = useMemo(() => filterOrganizations(organizations, query), [organizations, query]);
  const shown = matches.slice(0, shownLimit);
  const noStudio = useMemo(() => filterPeople(withoutStudio, query).slice(0, 10), [withoutStudio, query]);

  const pick = (org: AgencyOrganization) => { setSelectedId(org.id); setQuery(''); setOpen(false); };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      if (shown.length) setActive(i => (event.key === 'ArrowDown' ? (i + 1) % shown.length : (i - 1 + shown.length) % shown.length));
    } else if (event.key === 'Enter') {
      // Enter picks the highlighted studio instead of sending the whole form.
      if (open && shown[active]) { event.preventDefault(); pick(shown[active]); }
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  };

  return <div className="agency-account-picker">
    <input type="hidden" name="organizationId" value={selectedId} />
    <div className="agency-account-current" aria-live="polite">
      {selected
        ? <><span><strong>{accountTitle(selected)}</strong><AccountDetails org={selected} /></span>
          <button type="button" className="text-button" onClick={() => setSelectedId('')}>{t('admin.agency.account.unlink')}</button></>
        : <span>{t('admin.agency.field.organizationNone')}</span>}
    </div>
    <input type="search" role="combobox" aria-label={t('admin.agency.account.search')} placeholder={t('admin.agency.account.searchPlaceholder')}
      aria-expanded={open} aria-controls={listId} aria-autocomplete="list" autoComplete="off"
      aria-activedescendant={open && shown[active] ? `${id}-opt-${shown[active].id}` : undefined}
      value={query} onChange={event => { setQuery(event.target.value); setActive(0); setOpen(true); }}
      onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKeyDown} />
    {open && <div className="agency-account-results">
      <ul id={listId} role="listbox" aria-label={t('admin.agency.account.search')}>
        {shown.map((org, index) => <li key={org.id} id={`${id}-opt-${org.id}`} role="option" aria-selected={org.id === selectedId}
          className={index === active ? 'is-active' : undefined}
          onMouseDown={event => event.preventDefault()} onClick={() => pick(org)} onMouseEnter={() => setActive(index)}>
          <strong>{accountTitle(org)}</strong>
          <AccountDetails org={org} />
          {org.clientNames?.length ? <small>{t('admin.agency.account.fromDeals', { names: org.clientNames.join(', ') })}</small> : null}
        </li>)}
      </ul>
      {!shown.length && <p className="agency-account-note">{t('admin.agency.account.empty')}</p>}
      {matches.length > shown.length && <p className="agency-account-note">{t('admin.agency.account.more', { shown: shown.length, total: matches.length })}</p>}
      {noStudio.length > 0 && <div className="agency-account-nostudio">
        <p className="agency-account-note"><strong>{t('admin.agency.account.noStudioTitle')}</strong> {t('admin.agency.account.noStudioHint')}</p>
        <ul>{noStudio.map(person => <li key={person.email}>{personLine(person)}</li>)}</ul>
      </div>}
    </div>}
  </div>;
}

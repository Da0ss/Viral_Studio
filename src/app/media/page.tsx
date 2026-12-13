import { pageTitle } from '@/lib/i18n/page-title';
import { redirect } from 'next/navigation';
import { generatedVideoName, getMedia, mediaPageSize, parseMediaPage } from '@/lib/media';
import { MediaDownload } from '@/components/media-download';
import { MediaUpload } from '@/components/media-upload';
import { MediaVersions } from '@/components/media-versions';
import { getProjects, parseProjectFilters, pageSize as projectPageSize } from '@/lib/projects';
import { mediaNavigationUrl, singleQueryValue, type MediaSearchParams } from '@/lib/media-navigation';
import { getCurrentProfile } from '@/lib/profile';
import { translate, translateMessage } from '@/lib/i18n/messages';

export const generateMetadata = pageTitle('nav.media');

export default async function MediaPage({ searchParams }: { searchParams: Promise<MediaSearchParams> }) {
  const params = await searchParams;
  const page = parseMediaPage(singleQueryValue(params.page));
  const projectPage = parseMediaPage(singleQueryValue(params.projectPage));
  const filters = parseProjectFilters({ q: singleQueryValue(params.projectQuery), page: String(projectPage) });
  const result = await getMedia(page);
  if (!result.authenticated) redirect('/login?next=%2Fmedia');
  const [projectList, profile] = await Promise.all([getProjects(filters), getCurrentProfile()]);
  const locale = profile?.language ?? 'ru'; const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate(locale, key, vars);
  const projectPages = Math.max(1, Math.ceil(projectList.total / projectPageSize));
  const url = (mediaPage: number, selectionPage: number) => mediaNavigationUrl(mediaPage, selectionPage, filters.search);
  const pages = Math.max(1, Math.ceil(result.total / mediaPageSize));
  const shortDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: profile?.timezone ?? 'Asia/Qyzylorda' });
  const megabytes = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  const kindKey = (kind: string) => (['video', 'image', 'audio', 'document'].includes(kind) ? `media.kind.${kind}` : 'media.kind.document') as 'media.kind.video';
  // The project search helps only when there are several pages of projects to pick from.
  const showProjectSearch = Boolean(filters.search) || projectList.total > projectPageSize;
  const uploadable = projectList.projects.filter(item => item.role === 'owner' || item.role === 'editor').map(({ id, name }) => ({ id, name }));
  return <main className="page migration-page notifications-page media-page"><h1>{t('media.title')}</h1>
    <p>{t('media.description')}</p>
    {showProjectSearch && <form className="media-project-search" method="get"><input type="hidden" name="page" value={page} /><label>{t('media.searchProject')}<input name="projectQuery" type="search" placeholder={t('media.searchPlaceholder')} defaultValue={filters.search} maxLength={80} /></label><button className="ghost-button" type="submit">{t('media.findProject')}</button></form>}
    {projectList.error ? <p role="alert">{t('media.projectsError')}</p> : <><MediaUpload key={`${filters.search}:${projectPage}`} projects={uploadable} />{projectPages > 1 && <nav className="project-pagination" aria-label={t('media.searchProject')}>{projectPage > 1 && <a href={url(page, projectPage - 1)}>← {t('team.project')}</a>}<span>{t('media.projectPages',{page:projectPage,pages:projectPages})}</span>{projectPage < projectPages && <a href={url(page, projectPage + 1)}>{t('team.project')} →</a>}</nav>}</>}
    {result.error ? <p role="alert">{translateMessage(locale, result.error)}</p> : <>
      {!result.items.length && (page === 1
        ? <div className="media-empty"><p><strong>{t('media.noItems')}</strong></p><p>{t(uploadable.length ? 'media.emptyHint' : 'media.emptyHintNoProjects')}</p>
          {uploadable.length > 0 && <a className="ghost-button" href="#media-upload">{t('media.emptyAction')}</a>}</div>
        : <p className="media-empty">{t('media.noItemsPage')}</p>)}
      <div className="notifications-list">{result.items.map(item => <article className="notification-card" key={item.id}>
        {item.previewUrl && <video className="media-preview" src={item.previewUrl} controls playsInline preload="metadata" aria-label={t('generation.videoLabel')} />}
        <h2>{item.name === generatedVideoName ? t('media.generatedName', { date: shortDate.format(new Date(item.created_at)) }) : item.name}</h2>
        <p>{t(kindKey(item.kind))} · {t('media.megabytes', { size: megabytes.format(item.size_bytes / 1_048_576) })}</p>
        <MediaDownload id={item.id} canDelete={item.role === 'owner' || item.role === 'editor'} />
        <MediaVersions assetId={item.id} projectId={item.project_id} canUpload={item.role === 'owner' || item.role === 'editor'} />
      </article>)}</div>
      {pages > 1 && <nav className="project-pagination" aria-label={t('media.title')}>{page > 1 && <a href={url(page - 1, projectPage)}>{t('common.previous')}</a>}<span>{t('common.page',{page,pages})}</span>{page < pages && <a href={url(page + 1, projectPage)}>{t('common.next')}</a>}</nav>}
    </>}
  </main>;
}

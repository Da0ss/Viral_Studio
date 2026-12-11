'use client';
import { PageSkeleton } from '@/components/page-skeleton';
export default function Loading() { return <PageSkeleton variant="list" label="loading.app" pageClassName="migration-page notifications-page generations-page" subtitle={false} />; }

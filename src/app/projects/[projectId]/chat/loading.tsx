'use client';
import { PageSkeleton } from '@/components/page-skeleton';
export default function Loading() { return <PageSkeleton variant="chat" label="loading.messages" pageClassName="migration-page chat-page" subtitle={false} />; }

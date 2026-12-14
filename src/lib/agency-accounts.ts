import 'server-only';

import type { createAdminClient } from '@/lib/supabase/admin';
import { buildAccountDirectory, type AgencyAccountDirectory, type AgencyDeal, type AgencyOrganization } from '@/lib/agency';

type AdminClient = ReturnType<typeof createAdminClient>;

/**
 * Adds project names, members' emails and earlier client names to the studios of the deal form, so the team finds a
 * client's account by what it knows: the project named after the client, the email, or the name from an earlier contract. If the profiles cannot be read, the form keeps
 * the studio names alone rather than failing the page.
 */
export async function loadAccountDirectory(admin: AdminClient, organizations: AgencyOrganization[], deals: AgencyDeal[]): Promise<AgencyAccountDirectory> {
  const fallback: AgencyAccountDirectory = { organizations, withoutStudio: [] };
  try {
    const [members, profiles, projects] = await Promise.all([
      admin.from('organization_members').select('organization_id, user_id, role').limit(5000),
      admin.from('profiles').select('id, name, email').limit(5000),
      admin.from('projects').select('organization_id, name').order('created_at').limit(5000),
    ]);
    if (members.error || profiles.error || projects.error) {
      console.error('[admin/clients] account directory failed', { members: members.error?.code, profiles: profiles.error?.code, projects: projects.error?.code });
      return fallback;
    }
    return buildAccountDirectory(organizations, members.data ?? [], profiles.data ?? [], deals, projects.data ?? []);
  } catch {
    return fallback;
  }
}

import { NextRequest, NextResponse } from 'next/server';
import { DocsLoader } from '@/lib/docs/loader';
import { authenticateUser } from '@/lib/auth-utils';
import type { DocsIndex, Visibility } from '@/lib/docs/types';

/**
 * Internal docs (deployment, monitoring, developer guides) need sign-in.
 *
 * This route had no check, so `?action=index` or `?visibility=internal`
 * returned every internal doc to anyone. Signed-in users still get everything;
 * anonymous callers only ever get public docs, whatever visibility they ask for.
 */
function publicOnly(index: DocsIndex): DocsIndex {
  const isPublic = (doc: { visibility: Visibility }) => doc.visibility === 'public';
  const filterGroups = <K extends string>(groups: Record<K, DocsIndex['nodes']>) =>
    Object.fromEntries(
      Object.entries(groups).map(([key, docs]) => [key, (docs as DocsIndex['nodes']).filter(isPublic)])
    ) as Record<K, DocsIndex['nodes']>;

  const nodes = index.nodes.filter(isPublic);
  const slugs = new Set(nodes.map((doc) => doc.slug));
  return {
    nodes,
    categories: filterGroups(index.categories),
    byAudience: filterGroups(index.byAudience),
    bySlug: Object.fromEntries(Object.entries(index.bySlug).filter(([, doc]) => isPublic(doc))),
    searchIndex: index.searchIndex.filter((item) => slugs.has(item.slug))
  };
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const action = searchParams.get('action');
    const slug = searchParams.get('slug');
    const audience = searchParams.get('audience') as any;
    const category = searchParams.get('category') as any;
    const requestedVisibility = searchParams.get('visibility') as Visibility | null;
    const search = searchParams.get('search');

    const signedIn = !('error' in (await authenticateUser()));
    if (!signedIn && requestedVisibility === 'internal') {
      return NextResponse.json({ error: 'Sign in to view internal documentation' }, { status: 401 });
    }
    const visibility: Visibility | undefined = signedIn ? requestedVisibility || undefined : 'public';
    // Re-reading every doc from disk is not something anonymous callers get to trigger.
    const forceRefresh = signedIn && searchParams.get('forceRefresh') === 'true';

    switch (action) {
      case 'index':
        const index = await DocsLoader.getIndex(forceRefresh);
        return NextResponse.json(signedIn ? index : publicOnly(index));

      case 'doc':
        if (!slug) {
          return NextResponse.json({ error: 'Slug is required' }, { status: 400 });
        }
        const doc = await DocsLoader.getDocBySlug(slug, visibility);
        return NextResponse.json(doc);

      case 'filter':
        const filteredDocs = await DocsLoader.getDocsByFilter({
          audience,
          category,
          visibility,
          search: search || undefined
        });
        return NextResponse.json(filteredDocs);

      case 'search':
        if (!search) {
          return NextResponse.json({ error: 'Search query is required' }, { status: 400 });
        }
        const searchResults = await DocsLoader.searchDocs(search, visibility);
        return NextResponse.json(searchResults);

      case 'categories':
        const categories = await DocsLoader.getCategories(visibility);
        return NextResponse.json(categories);

      case 'audiences':
        const audiences = await DocsLoader.getAudiences(visibility);
        return NextResponse.json(audiences);

      default:
        return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }
  } catch (error) {
    console.error('Docs API error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

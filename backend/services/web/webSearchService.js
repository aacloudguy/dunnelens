/**
 * Web Search Service for DunneLens
 * Aggregates results across open, accessible knowledge sources:
 * - Wikipedia / Wikimedia (encyclopedic topics, manga, novels, science, history, reference)
 * - Open Library (books, novels, authors, publications)
 * - Crossref (academic research papers, journals, scholarly articles)
 * - DuckDuckGo Instant Topics (definitions, tech docs, general topics)
 * 
 * Provides unified, structured search results with provenance, snippet, and source types.
 *
 * A site that does not want programs to search it is not searched: the page links to the site's own
 * search instead, for the person to use in their browser (user decision 2026-12-29). Project
 * Gutenberg is one: its robots.txt excludes its search, and the catalogue used before refuses apps.
 * To move another source there, take its ask() out of searchSources and add it to `elsewhere`.
 */

/** Each site's own search page, for a browser. */
const SEARCH_PAGES = {
  'Project Gutenberg': (q) => `https://www.gutenberg.org/ebooks/search/?query=${q}`,
  Wikipedia: (q) => `https://en.wikipedia.org/w/index.php?search=${q}`,
  'Open Library': (q) => `https://openlibrary.org/search?q=${q}`,
  Crossref: (q) => `https://search.crossref.org/search/works?q=${q}&from_ui=yes`,
  arXiv: (q) => `https://arxiv.org/search/?query=${q}&searchtype=all`,
  'IETF RFCs': (q) => `https://datatracker.ietf.org/doc/search?name=${q}&rfcs=on`,
  DuckDuckGo: (q) => `https://duckduckgo.com/?q=${q}`,
};

class WebSearchService {
  constructor() {
    this.timeoutMs = 6000;
  }

  /**
   * Search across knowledge sources
   * @param {string} query Search terms
   * @param {object} options
   * @param {string} [options.category='all'] 'all' | 'books' | 'research' | 'manga' | 'tech' | 'reference'
   * @param {number} [options.limit=10]
   * @returns {Promise<Array<object>>}
   */
  async search(query, options = {}) {
    return (await this.searchSources(query, options)).results;
  }

  /**
   * The same search, with the sources that did not answer (an error, a refusal or no reply in
   * time), so that "nothing found" is never said for a source that was not heard, and the sites to
   * search in the browser (`elsewhere`). Both are { name, url } with the site's own search page.
   * @returns {Promise<{ results: Array<object>, unanswered: Array<object>, elsewhere: Array<object> }>}
   */
  async searchSources(query, options = {}) {
    if (!query || query.trim() === '') {
      return { results: [], unanswered: [], elsewhere: [] };
    }

    const trimmedQuery = query.trim();
    const category = (options.category || 'all').toLowerCase();
    const limit = options.limit || 12;

    const results = [];

    // If query is a direct URL, create a direct URL result first
    if (/^https?:\/\//i.test(trimmedQuery)) {
      try {
        const parsed = new URL(trimmedQuery);
        results.push({
          id: `url-${Date.now()}`,
          title: `Direct Webpage: ${parsed.hostname}${parsed.pathname}`,
          url: trimmedQuery,
          sourceSite: parsed.hostname.replace(/^www\./, ''),
          sourceType: 'document',
          snippet: `Import content directly from web address: ${trimmedQuery}`,
          author: null,
          publishedDate: null,
          isAccessible: true,
        });
      } catch {
        // Not a valid URL, proceed with normal search
      }
    }

    const page = (name) => ({ name, url: SEARCH_PAGES[name](encodeURIComponent(trimmedQuery)) });
    const elsewhere = [];
    const asked = [];
    const ask = (name, answer) => asked.push({ name, answer });

    if (category === 'all' || category === 'reference' || category === 'manga' || category === 'tech') {
      ask('Wikipedia', this.searchWikipedia(trimmedQuery, 6));
    }

    if (category === 'all' || category === 'books' || category === 'novel' || category === 'literature') {
      ask('Open Library', this.searchOpenLibrary(trimmedQuery, 4));
      if (results.length === 0) elsewhere.push(page('Project Gutenberg')); // not for a web address
    }

    if (category === 'all' || category === 'research' || category === 'academic') {
      ask('Crossref', this.searchCrossref(trimmedQuery, 4));
      ask('arXiv', this.searchArXiv(trimmedQuery, 4));
    }

    if (category === 'all' || category === 'tech' || category === 'reference') {
      ask('IETF RFCs', this.searchTechnicalDocs(trimmedQuery, 4));
      ask('DuckDuckGo', this.searchDuckDuckGo(trimmedQuery, 4));
    }

    const settled = await Promise.allSettled(asked.map((a) => a.answer));
    const unanswered = [];
    settled.forEach((res, i) => {
      if (res.status === 'fulfilled') results.push(...res.value);
      else unanswered.push(page(asked[i].name));
    });

    // Deduplicate by URL
    const seenUrls = new Set();
    const deduplicated = [];
    for (const item of results) {
      if (!item.url) continue;
      const normalizedUrl = item.url.replace(/\/$/, '').toLowerCase();
      if (!seenUrls.has(normalizedUrl)) {
        seenUrls.add(normalizedUrl);
        deduplicated.push(item);
      }
    }

    return { results: deduplicated.slice(0, limit), unanswered, elsewhere };
  }

  /**
   * Search Wikipedia API
   */
  async searchWikipedia(query, max = 5) {
    try {
      const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&utf8=1&srlimit=${max}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'DunneLens/1.0 (Personal Knowledge Library)' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data.query || !Array.isArray(data.query.search)) return [];

      return data.query.search.map((item) => {
        const cleanSnippet = (item.snippet || '')
          .replace(/<span class="searchmatch">/g, '')
          .replace(/<\/span>/g, '')
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, '&')
          .replace(/&#039;/g, "'");

        const articleSlug = encodeURIComponent(item.title.replace(/\s+/g, '_'));
        const articleUrl = `https://en.wikipedia.org/wiki/${articleSlug}`;

        // Infer source type
        let sourceType = 'reference';
        const titleLower = item.title.toLowerCase();
        const snippetLower = cleanSnippet.toLowerCase();
        if (snippetLower.includes('manga') || snippetLower.includes('anime') || snippetLower.includes('comic')) {
          sourceType = 'manga';
        } else if (snippetLower.includes('novel') || snippetLower.includes('fiction')) {
          sourceType = 'novel';
        } else if (snippetLower.includes('study') || snippetLower.includes('theory') || snippetLower.includes('research')) {
          sourceType = 'research';
        } else if (snippetLower.includes('software') || snippetLower.includes('computer') || snippetLower.includes('algorithm')) {
          sourceType = 'technical';
        }

        return {
          id: `wiki-${item.pageid || Math.random().toString(36).substring(2, 8)}`,
          title: item.title,
          url: articleUrl,
          sourceSite: 'Wikipedia',
          sourceType,
          snippet: cleanSnippet || `Comprehensive reference material on ${item.title}.`,
          author: 'Wikipedia Contributors',
          publishedDate: item.timestamp ? new Date(item.timestamp).toLocaleDateString() : null,
          wordCountEst: item.wordcount || null,
          isAccessible: true,
        };
      });
    } catch (err) {
      console.warn('[WebSearchService] Wikipedia search error:', err.message);
      throw err;
    }
  }

  /**
   * Search Open Library API
   */
  async searchOpenLibrary(query, max = 5) {
    try {
      const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=${max}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'DunneLens/1.0' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data.docs || !Array.isArray(data.docs)) return [];

      return data.docs.map((doc, idx) => {
        const title = doc.title || 'Untitled Book';
        const author = Array.isArray(doc.author_name) ? doc.author_name.join(', ') : (doc.author_name || 'Unknown Author');
        const year = doc.first_publish_year ? `First published ${doc.first_publish_year}` : '';
        const subjects = Array.isArray(doc.subject) ? doc.subject.slice(0, 3).join(', ') : '';
        const snippet = [year, subjects ? `Topics: ${subjects}` : ''].filter(Boolean).join(' • ') || `Catalog record for ${title}.`;

        const workKey = doc.key || `/works/OL${idx}`;
        const bookUrl = `https://openlibrary.org${workKey}`;

        return {
          id: `openlib-${doc.cover_edition_key || idx}-${Math.random().toString(36).substring(2, 6)}`,
          title,
          url: bookUrl,
          sourceSite: 'Open Library',
          sourceType: 'book',
          snippet,
          author,
          publishedDate: doc.first_publish_year ? String(doc.first_publish_year) : null,
          isAccessible: true,
        };
      });
    } catch (err) {
      console.warn('[WebSearchService] OpenLibrary search error:', err.message);
      throw err;
    }
  }

  /**
   * Search Crossref Academic API
   */
  async searchCrossref(query, max = 5) {
    try {
      const url = `https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=${max}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'DunneLens/1.0' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data.message || !Array.isArray(data.message.items)) return [];

      return data.message.items.map((item, idx) => {
        const title = Array.isArray(item.title) ? item.title[0] : (item.title || 'Academic Research Article');
        let author = 'Scholarly Authors';
        if (Array.isArray(item.author) && item.author.length > 0) {
          author = item.author
            .slice(0, 3)
            .map((a) => `${a.given || ''} ${a.family || ''}`.trim())
            .filter(Boolean)
            .join(', ');
          if (item.author.length > 3) author += ' et al.';
        }

        const publisher = item.publisher || 'Academic Journal';
        const year = item.created?.['date-parts']?.[0]?.[0] || '';
        const rawAbstract = item.abstract || '';
        const cleanAbstract = rawAbstract
          .replace(/<[^>]+>/g, '')
          .slice(0, 200);

        const snippet = cleanAbstract 
          ? (cleanAbstract + '...') 
          : `Peer-reviewed scholarly work published by ${publisher}${year ? ` in ${year}` : ''}.`;

        const workUrl = item.URL || (item.DOI ? `https://doi.org/${item.DOI}` : `https://api.crossref.org/works/${idx}`);

        return {
          id: `crossref-${item.DOI ? item.DOI.replace(/[^a-zA-Z0-9]/g, '') : idx}`,
          title,
          url: workUrl,
          sourceSite: publisher,
          sourceType: 'research',
          snippet,
          author,
          publishedDate: year ? String(year) : null,
          isAccessible: true,
        };
      });
    } catch (err) {
      console.warn('[WebSearchService] Crossref search error:', err.message);
      throw err;
    }
  }

  /**
   * Search DuckDuckGo Instant Topics
   */
  async searchDuckDuckGo(query, max = 4) {
    try {
      const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'DunneLens/1.0' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const results = [];

      if (data.Heading && (data.AbstractText || data.AbstractURL)) {
        results.push({
          id: `ddg-main-${Math.random().toString(36).substring(2, 7)}`,
          title: data.Heading,
          url: data.AbstractURL || `https://duckduckgo.com/?q=${encodeURIComponent(query)}`,
          sourceSite: data.AbstractSource || 'DuckDuckGo Knowledge',
          sourceType: 'reference',
          snippet: data.AbstractText || `Key summary for ${data.Heading}`,
          author: null,
          publishedDate: null,
          isAccessible: !!data.AbstractURL,
        });
      }

      if (Array.isArray(data.RelatedTopics)) {
        for (const topic of data.RelatedTopics.slice(0, max)) {
          if (topic.Text && topic.FirstURL) {
            results.push({
              id: `ddg-rel-${Math.random().toString(36).substring(2, 7)}`,
              title: topic.Text.split(' - ')[0] || topic.Text.slice(0, 50),
              url: topic.FirstURL,
              sourceSite: 'DuckDuckGo Reference',
              sourceType: 'article',
              snippet: topic.Text,
              author: null,
              publishedDate: null,
              isAccessible: true,
            });
          }
        }
      }

      return results;
    } catch (err) {
      console.warn('[WebSearchService] DuckDuckGo search error:', err.message);
      throw err;
    }
  }

  /**
   * Search arXiv Academic & Science Repository
   */
  async searchArXiv(query, max = 4) {
    try {
      const url = `http://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${max}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'DunneLens/1.0 (Scholarly Knowledge Explorer)' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const xml = await res.text();

      const results = [];
      const entryRegex = /<entry>([\s\S]*?)<\/entry>/gi;
      let match;
      while ((match = entryRegex.exec(xml)) !== null && results.length < max) {
        const entryStr = match[1];
        const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(entryStr);
        const summaryMatch = /<summary>([\s\S]*?)<\/summary>/i.exec(entryStr);
        const idMatch = /<id>([\s\S]*?)<\/id>/i.exec(entryStr);
        const publishedMatch = /<published>([\s\S]*?)<\/published>/i.exec(entryStr);

        const authors = [];
        const authorRegex = /<author>\s*<name>([\s\S]*?)<\/name>/gi;
        let authMatch;
        while ((authMatch = authorRegex.exec(entryStr)) !== null) {
          authors.push(authMatch[1].trim());
        }

        const rawTitle = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : 'arXiv Research Paper';
        const rawSummary = summaryMatch ? summaryMatch[1].replace(/\s+/g, ' ').trim() : '';
        const rawId = idMatch ? idMatch[1].trim() : '';
        const pubYear = publishedMatch ? new Date(publishedMatch[1].trim()).getFullYear() : null;

        const articleUrl = rawId || `https://arxiv.org/abs/${encodeURIComponent(query)}`;

        results.push({
          id: `arxiv-${rawId.split('/').pop() || Math.random().toString(36).substring(2, 7)}`,
          title: rawTitle,
          url: articleUrl,
          sourceSite: 'arXiv.org',
          sourceType: 'research',
          snippet: rawSummary.slice(0, 240) + (rawSummary.length > 240 ? '…' : ''),
          author: authors.length > 0 ? (authors.slice(0, 3).join(', ') + (authors.length > 3 ? ' et al.' : '')) : 'arXiv Researcher',
          publishedDate: pubYear ? String(pubYear) : null,
          isAccessible: true,
        });
      }

      return results;
    } catch (err) {
      console.warn('[WebSearchService] arXiv search error:', err.message);
      throw err;
    }
  }

  /**
   * Search IETF RFC Technical Specifications & Standards
   */
  async searchTechnicalDocs(query, max = 4) {
    try {
      const trimmed = query.trim();
      const rfcMatch = trimmed.match(/^(?:rfc\s*)?(\d+)$/i);

      let url;
      if (rfcMatch) {
        const num = rfcMatch[1];
        url = `https://datatracker.ietf.org/api/v1/doc/document/?format=json&name=rfc${num}`;
      } else {
        url = `https://datatracker.ietf.org/api/v1/doc/document/?format=json&limit=${max}&type=rfc&title__contains=${encodeURIComponent(trimmed)}`;
      }

      const res = await fetch(url, {
        headers: { 'User-Agent': 'DunneLens/1.0 (Technical Specifications Explorer)' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      let objects = Array.isArray(data.objects) ? data.objects : [];

      // Fallback if type=rfc returned 0 results for non-RFC-numbered queries
      if (objects.length === 0 && !rfcMatch) {
        const fallbackUrl = `https://datatracker.ietf.org/api/v1/doc/document/?format=json&limit=${max}&title__contains=${encodeURIComponent(trimmed)}`;
        const fallbackRes = await fetch(fallbackUrl, {
          headers: { 'User-Agent': 'DunneLens/1.0 (Technical Specifications Explorer)' },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!fallbackRes.ok) throw new Error(`HTTP ${fallbackRes.status}`);
        const fallbackData = await fallbackRes.json();
        if (Array.isArray(fallbackData.objects)) {
          objects = fallbackData.objects;
        }
      }

      return objects.slice(0, max).map((item) => {
        const title = item.title || item.name || 'Technical Specification';
        const rfcName = item.name || 'RFC Standard';
        const docUrl = `https://www.rfc-editor.org/rfc/${rfcName}.html`;
        const snippet = item.abstract || `IETF technical standard and RFC internet specification: ${title}.`;

        return {
          id: `ietf-${item.name || Math.random().toString(36).substring(2, 7)}`,
          title: `${title} (${rfcName.toUpperCase()})`,
          url: docUrl,
          sourceSite: 'IETF / RFC Standards',
          sourceType: 'technical',
          snippet: snippet.slice(0, 240) + (snippet.length > 240 ? '…' : ''),
          author: 'IETF Standards Group',
          publishedDate: item.time ? String(new Date(item.time).getFullYear()) : null,
          isAccessible: true,
        };
      });
    } catch (err) {
      console.warn('[WebSearchService] Technical docs search error:', err.message);
      throw err;
    }
  }
}

module.exports = new WebSearchService();

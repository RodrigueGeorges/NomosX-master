import json, os
D = os.path.dirname(os.path.abspath(__file__))
def rd(name):
    return open(os.path.join(D, name), encoding='utf8').read()

sources = [
  { 'srcRef': 20, 'srcId': 'washingtoninstitute.org/policynote168', 'title': 'Gulf Public Opinion in an Unsettled Era: Views on the United States, Israel, Iran, and Outside Powers (Policy Note 168)', 'year': '2026', 'type': 'think_tank_survey', 'weak': False, 'url': 'https://washingtoninstitute.org/sites/default/files/pdf/PolicyNote168ClevelandDent.pdf', 'text': rd('policynote168.utf8.txt') },
  { 'srcRef': 21, 'srcId': 'inss.org.il/no2103', 'title': "Saudi Arabia's New Approach to Israel and the Normalization Process (INSS No. 2103)", 'year': '2026', 'type': 'think_tank', 'weak': False, 'url': 'https://inss.org.il/wp-content/uploads/2026/02/No.-2103.pdf', 'text': rd('inss2103.utf8.txt') },
  { 'srcRef': 22, 'srcId': 'spa.gov.sa/w2649227', 'title': 'Saudi Arabia, Turkiye, and Pakistan Issue Joint Statement of the Makkah Al-Mukarramah Summit for Joint Defence', 'year': '2026', 'type': 'official_statement', 'weak': False, 'url': 'https://www.spa.gov.sa/en/w2649227', 'text': rd('spa-mecca.txt') },
  { 'srcRef': 23, 'srcId': 'unsco.unmissions.org/api', 'title': 'The Arab Peace Initiative — official translation adopted by the Arab summit in Beirut, 28 March 2002 (UN OCHA mirror)', 'year': '2002', 'type': 'official_document', 'weak': False, 'url': 'https://unsco.unmissions.org/sites/default/files/api.pdf', 'text': rd('api-un.txt') },
  { 'srcRef': 24, 'srcId': 'trumpwhitehouse.archives.gov/abraham-accords-declaration', 'title': 'The Abraham Accords Declaration (White House, 15 September 2020)', 'year': '2020', 'type': 'official_document', 'weak': False, 'url': 'https://trumpwhitehouse.archives.gov/briefings-statements/the-abraham-accords-declaration', 'text': rd('whitehouse-decl.txt') },
  { 'srcRef': 25, 'srcId': 'reuters.com/5f374b32b07b', 'title': 'No final Saudi nuclear power deal until Riyadh recognizes Israel, US says (Reuters, 12 Dec 2026)', 'year': '2026', 'type': 'wire', 'weak': False, 'url': 'https://www.reuters.com/5f374b32b07b/world/middle-east/no-final-saudi-nuclear-power-deal-until-riyadh-recognizes-israel-us-says-2026-12-12/', 'text': rd('reuters.txt') if os.path.exists(os.path.join(D,'reuters.txt')) else '' },
  { 'srcRef': 26, 'srcId': 'en.yenisafak.com/3727045', 'title': "Trump says Saudi Arabia is 'very close' to joining Abraham Accords (Yeni Safak/AA, 23 Dec 2026)", 'year': '2026', 'type': 'press', 'weak': False, 'url': 'https://en.yenisafak.com/world/trump-says-saudi-arabia-close-to-abraham-accords-3727045', 'text': rd('yenisafak.txt') },
  { 'srcRef': 27, 'srcId': 'pmedia.ps/26412', 'title': 'Saudi Official: Kingdom Ready to Host Negotiations Between Eizenkot and Abbas for Comprehensive Peace (Pmedia, 23 Dec 2026)', 'year': '2026', 'type': 'official_agency', 'weak': False, 'url': 'https://pmedia.ps/2026/12/23/saudi-official-kingdom-ready-to-host-negotiations-between-eizenkot-and-abbas-for-comprehensive-peace/?lang=en', 'text': rd('pmedia.txt') },
  { 'srcRef': 28, 'srcId': 'ynetnews.com/rjlur7qe7e', 'title': 'Trump holds up Saudi nuclear deal until kingdom normalizes ties with Israel (Ynet/WSJ, 11 Dec 2026)', 'year': '2026', 'type': 'press', 'weak': False, 'url': 'https://www.ynetnews.com/article/rjlur7qe7e', 'text': rd('ynet.txt') },
  { 'srcRef': 29, 'srcId': 'jpost.com/article-919107', 'title': 'Saudi prepared to host talks between Eisenkot, PA\u2019s Abbas to advance two-state solution (JPost/KAN, 23 Dec 2026)', 'year': '2026', 'type': 'press', 'weak': False, 'url': 'https://www.jpost.com/israel-news/article-919107', 'text': rd('jpost.txt') },
]
# trim nav-heavy texts: keep article windows
import re
def trim(name, start_pat, end_pat=None):
    t = sources[name-20]['text'] if False else None
for s in sources:
    if s['srcRef'] == 25 and not s['text']:
        s['text'] = rd('reuters-webfetch.txt') if os.path.exists(os.path.join(D,'reuters-webfetch.txt')) else ''
json.dump(sources, open(os.path.join(D,'..','..','scripts','v17-sources.json'),'w',encoding='utf8'), ensure_ascii=False, indent=1)
for s in sources:
    print(s['srcRef'], s['title'][:60], '| text:', len(s['text']))

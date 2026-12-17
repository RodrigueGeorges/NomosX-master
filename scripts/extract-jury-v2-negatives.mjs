import { PrismaClient } from '@prisma/client';
import { writeFileSync } from 'fs';
const prisma = new PrismaClient();
const IDS = ["cmuboaeql013jbahnbdmyy9gj","cmubm3f8m01joy6hyifdjz1m9","cmtycn22z01lnjxfamli4of8j","cmt7oxytj032k6sj15s93f1n6","cmt4ue928027s2yocl65phewq","cmt4r7l6a03zi98zwp8okkzn5","cmt4qpcvf02ej98zw4uvyc10z","cmt4kepee018vt49h42x6b8jo","cmt49g8pl044pzoc8b7lu9d30","cmt46qr9w01mupxfgpozpbr1e","cmt451ae50a0eti84s60dlrvk","cmt36vqmc026lvtn0js7srwhp","cmt1uhbza01dpmu4gq0awt8zh","cmsxn0gsw04p35da7wwsqzgr5","cmsxkzxc9024w2f56dxuwnvrt","cmsuic4j403zlgyjhsxag21sh","cmsuhg72e01vpjb6ug4xs1575","cmsugtkmx02si5otnsdp86z35","cmsufgtdx02uqv7s44jdbffml","cmsucl97r03n812ho5skfnk18","cmsu675i204cw76c63stp63qs"];
try {
  const pubs = await prisma.thinkTankPublication.findMany({
    where: { id: { in: IDS } },
    select: { id: true, title: true, html: true, trustScore: true, status: true },
  });
  console.log('publications found:', pubs.length, '/', IDS.length);
  const checks = await prisma.thinkTankQualityCheck.findMany({
    where: { publicationId: { in: IDS } },
    select: { publicationId: true, checkType: true, passed: true, score: true, details: true },
  });
  console.log('quality checks found:', checks.length);
  writeFileSync('data/calibration/jury-v2-negatives-raw.json', JSON.stringify({ pubs, checks }, null, 1));
  console.log('written — sample check keys:', checks[0] ? JSON.stringify(checks[0].details).slice(0, 150) : 'none');
} catch (e) {
  console.error('EXTRACT ERROR:', e.message?.slice(0, 300));
} finally {
  await prisma.$disconnect();
}

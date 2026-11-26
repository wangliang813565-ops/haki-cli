// 名字档案：新旧两套名字集中放在这里。写入、删除、归属判断都按档案走，迁移、回滚、认旧名残留用同一套代码。
// 旧名（litcell）只出现在 LEGACY 这一份里，别处不写。
export const BRAND = 'HAKI.'

export const NEW = {
  key: 'haki',
  cli: 'haki-cli',
  server: 'haki',
  dirName: '.haki',
  winDir: 'haki',
  bak: '.bak-haki-',
  tmp: 'haki-tmp',
  codexBegin: '# >>> haki-cli begin',
  codexEnd: '# <<< haki-cli end',
  skillDir: 'haki',
  marker: '.installed-by-haki-cli',
  envUrl: 'HAKI_URL',
  envTokenFile: 'HAKI_TOKEN_FILE',
}

export const LEGACY = {
  key: 'litcell',
  cli: 'litcell-cli',
  server: 'litcell',
  dirName: '.litcell',
  winDir: 'litcell',
  bak: '.bak-litcell-',
  tmp: 'litcell-tmp',
  codexBegin: '# >>> litcell-cli begin',
  codexEnd: '# <<< litcell-cli end',
  skillDir: 'litcell',
  marker: '.installed-by-litcell-cli',
  envUrl: 'LITCELL_URL',
  envTokenFile: 'LITCELL_TOKEN_FILE',
}

export const withProf = (ctx, prof) => ({ ...ctx, prof })
export const isLegacy = (ctx) => ctx.prof === LEGACY

/** 旧版（v0.1.1）的备用命令：旧记录里有没做完的重新接入时，请用户先用它做完。 */
export const LEGACY_NPX_GIT = 'npx --allow-git=root github:wangliang813565-ops/litcell-cli#v0.1.1 install'

/** 机构图 · 部门与岗位维护（v22 部门表 / 岗位表，v23 四级岗位 + 部门负责人，v26 种子只种一次）。
 *
 *  机构图和人员台账共用这一套：这里改的部门、岗位、层级、顺序、负责人，
 *  图面与人员台账的下拉立刻跟着变；岗位改名同步人员岗位文本，部门改名同步人员部门名与负责人岗位名。
 *  所有岗位（含「项目经理」「部门负责人」「总监理工程师」）和部门都能改名、删、加——
 *  出厂项只种一次，删掉不会在下一次刷新时复活。
 */

import { useEffect, useState } from 'react';
import type { OrgPost, OrgStructure } from '@/core/types';
import { api } from '@/core/api';
import { Button, Sheet } from '@/ui';

const bySort = (a: { sortNo: number; name: string }, b: { sortNo: number; name: string }) =>
  a.sortNo - b.sortNo || a.name.localeCompare(b.name, 'zh-Hans-CN');

const today = (): string => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const LEVEL_TITLE: Record<number, string> = {
  1: '正职',
  2: '副职',
  3: '班子成员',
  4: '部门内',
};

/** 同名岗位 / 部门加序号：「新岗位」→「新岗位 2」 */
const uniqueName = (base: string, taken: string[]): string => {
  const set = new Set(taken.map((s) => s.trim()));
  if (!set.has(base)) return base;
  let n = 2;
  while (set.has(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
};

export function OrgStructureSheet({
  projectId,
  structure,
  onChanged,
  onClose,
  onError,
}: {
  projectId: string;
  structure: OrgStructure;
  /** 改完回刷：机构图与人员台账一起刷 */
  onChanged: () => Promise<void> | void;
  onClose: () => void;
  onError: (msg: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [newDept, setNewDept] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  /** 两段式删除：第一次点「删除」只是选中，再点一次才真删（不用原生弹窗） */
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setPending(null);
    try {
      await fn();
      await onChanged();
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const all = [...structure.posts, ...structure.departments.flatMap((d) => d.posts)];
  /* 每层各自有 0..n 的顺序，分开列，混在一张表里会排串 */
  const postsOf = (level: number) => all.filter((p) => p.level === level).sort(bySort);
  const l1Posts = postsOf(1);
  const l2Posts = postsOf(2);
  const l3Posts = postsOf(3);

  /** 顺序落成 0..n-1，只有真变了的才写库 */
  const reorder = async (
    list: { id: string }[],
    moved: number,
    dir: -1 | 1,
    save: (id: string, sortNo: number) => Promise<unknown>,
  ) => {
    const j = moved + dir;
    if (moved < 0 || j < 0 || j >= list.length) return;
    const arr = [...list];
    [arr[moved], arr[j]] = [arr[j], arr[moved]];
    for (let i = 0; i < arr.length; i += 1) await save(arr[i].id, i);
  };

  const savePost = (post: OrgPost, patch: Partial<OrgPost> = {}) =>
    api.orgPostSave({
      id: post.id,
      projectId,
      name: patch.name ?? post.name,
      level: patch.level ?? post.level,
      deptId: patch.deptId !== undefined ? patch.deptId : post.deptId,
      sortNo: patch.sortNo ?? post.sortNo,
      leader: patch.leader !== undefined ? patch.leader : post.leader,
    });

  /** 新建岗位：名字自动避重，排在同层（同部门）最后 */
  const addPost = (level: number, deptId: string | null) =>
    run(async () => {
      const siblings =
        level < 4 ? postsOf(level) : (structure.departments.find((d) => d.id === deptId)?.posts ?? []);
      const name = uniqueName('新岗位', siblings.map((p) => p.name));
      await api.orgPostSave({ projectId, name, level, deptId, sortNo: siblings.length, leader: false });
      setNotice(`已新增「${name}」，直接改名字就行`);
    });

  /** 在这个岗位上直接建一行人员，姓名留给图上 / 台账里填 */
  const addPersonToPost = (post: OrgPost) =>
    run(async () => {
      const deptId = post.deptId ?? '';
      const deptName = structure.departments.find((d) => d.id === deptId)?.name ?? '';
      await api.personSave({
        projectId,
        orgId: null,
        name: '待填写',
        role: post.name,
        phone: '',
        idCardNo: '',
        idAddress: '',
        age: 0,
        ethnicity: '汉族',
        certType: '',
        certNo: '',
        certExpire: '',
        trade: '',
        entryDate: today(),
        status: '在场',
        dept: deptName,
        deptId,
      });
      setNotice(`已在「${post.name}」下新建一行人员，关掉面板回到图上填姓名即可`);
    });

  const moveTop = (list: OrgPost[], i: number, dir: -1 | 1) =>
    run(() => reorder(list, i, dir, (id, sortNo) => savePost({ ...list.find((p) => p.id === id)! }, { sortNo })));

  const moveDept = (i: number, dir: -1 | 1) =>
    run(() =>
      reorder(structure.departments, i, dir, async (id, sortNo) => {
        const d = structure.departments.find((x) => x.id === id)!;
        await api.orgDeptSave({ id: d.id, projectId, name: d.name, sortNo });
      }),
    );

  /** 岗位改名：后端会把人员台账里同岗位的人一起改 */
  const renamePost = (post: OrgPost, name: string) =>
    run(async () => {
      await savePost(post, { name });
      setNotice(`「${post.name}」已改名为「${name}」，人员台账里这个岗位的人也同步改了`);
    });

  /** 部门改名：后端会同步人员部门名与该部门负责人岗位名 */
  const renameDept = (deptId: string, oldName: string, name: string) =>
    run(async () => {
      const dept = structure.departments.find((d) => d.id === deptId)!;
      await api.orgDeptSave({ id: deptId, projectId, name, sortNo: dept.sortNo });
      setNotice(`部门「${oldName}」已改名为「${name}」，人员台账的归口与负责人岗位一起改了`);
    });

  const deletePost = (post: OrgPost) =>
    run(async () => {
      const r = await api.orgPostDelete(post.id);
      setNotice(
        r.persons > 0
          ? `已删除岗位「${post.name}」：${r.persons} 人的岗位名保留在人员台账，图上归入「其他人员」，可在台账里重新选岗位`
          : `已删除岗位「${post.name}」`,
      );
    });

  const deleteDept = (deptId: string, name: string) =>
    run(async () => {
      const r = await api.orgDeptDelete(deptId);
      setNotice(
        `已删除部门「${name}」：${r.posts} 个岗位一并移除${
          r.persons > 0 ? `，${r.persons} 人的归口已清空、岗位名保留，请到人员台账重新归口` : ''
        }`,
      );
    });

  /** 行内改名输入：回车提交、Esc 还原、失焦提交 */
  const nameField = (value: string, commit: (v: string) => void) => ({
    defaultValue: value,
    onBlur: (e: React.FocusEvent<HTMLInputElement>) => {
      const v = e.target.value.trim();
      if (!v || v === value) {
        e.target.value = value;
        return;
      }
      commit(v);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') e.currentTarget.blur();
      if (e.key === 'Escape') {
        e.currentTarget.value = value;
        e.currentTarget.blur();
      }
    },
  });

  /** 删除按钮：第一下选中，第二下执行 */
  const deleteButton = (id: string, label: string, runIt: () => void) => {
    const armed = pending === id;
    return (
      <Button
        size="sm"
        variant={armed ? 'primary' : 'quiet'}
        style={
          armed
            ? { background: 'var(--system-red)', borderColor: 'var(--system-red)', color: '#fff' }
            : { color: 'var(--system-red)' }
        }
        disabled={busy}
        title={armed ? `再点一次就删除「${label}」` : '删除（会先让你确认一次）'}
        onClick={() => (armed ? runIt() : setPending(id))}
      >
        {armed ? '确认删除' : '删除'}
      </Button>
    );
  };

  const sections = [
    { level: 1, label: '第一层 · 正职', list: l1Posts, hint: '一般只有项目经理' },
    { level: 2, label: '第二层 · 副职', list: l2Posts, hint: '项目副经理、执行经理、现场经理' },
    { level: 3, label: '第三层 · 班子成员', list: l3Posts, hint: '施工经理、总工程师、各条线总监 / 负责人等' },
  ];

  /** 岗位行的内容（调用处负责套 <li>） */
  const postRowInner = (post: OrgPost, list: OrgPost[], i: number, withPerson: boolean) => (
    <>
      {withPerson ? (
        <button
          type="button"
          className={`orgstruct-leader${post.leader ? ' is-on' : ''}`}
          disabled={busy}
          title={post.leader ? '本部门负责人' : '点一下设为部门负责人'}
          aria-pressed={post.leader}
          onClick={() => void run(() => savePost(post, { leader: !post.leader }))}
        >
          {post.leader ? '负责人' : '设为负责人'}
        </button>
      ) : (
        <span className="orgstruct-level">{LEVEL_TITLE[post.level] ?? ''}</span>
      )}
      <input
        className="input"
        key={`${post.id}:${post.name}`}
        aria-label="岗位名称"
        title="回车或移开光标即保存，Esc 还原"
        {...nameField(post.name, (v) => renamePost(post, v))}
      />
      {withPerson ? (
        <Button size="sm" variant="quiet" disabled={busy} title="在这个岗位上新建一行人员" onClick={() => void addPersonToPost(post)}>
          ＋人
        </Button>
      ) : null}
      <Button
        size="sm"
        variant="quiet"
        disabled={busy || i === 0}
        onClick={() => void moveTop(list, i, -1)}
        aria-label="上移"
      >
        ↑
      </Button>
      <Button
        size="sm"
        variant="quiet"
        disabled={busy || i === list.length - 1}
        onClick={() => void moveTop(list, i, 1)}
        aria-label="下移"
      >
        ↓
      </Button>
      {withPerson ? null : (
        <Button
          size="sm"
          variant="quiet"
          disabled={busy}
          onClick={() => void run(() => savePost(post, { level: post.level >= 3 ? post.level - 1 : post.level + 1 }))}
          title="在正职 / 副职 / 班子成员之间换一层"
        >
          {post.level >= 3 ? '升一层' : '降一层'}
        </Button>
      )}
      {deleteButton(post.id, post.name, () => void deletePost(post))}
    </>
  );

  return (
    <Sheet
      title="部门与岗位"
      onClose={onClose}
      footer={
        <>
          <span className="toolbar-meta">
            机构图与人员台账共用这套部门与岗位 · 改名与删除立即同步，出厂项删掉不会再补回来
          </span>
          <div style={{ flex: 1 }} />
          <Button variant="primary" onClick={onClose}>
            完成
          </Button>
        </>
      }
    >
      <div className="stack" style={{ gap: 16 }}>
        {notice ? (
          <div className="notice" onClick={() => setNotice(null)}>
            {notice}
          </div>
        ) : null}

        {sections.map((group) => (
          <section className="orgstruct-sec" key={group.level}>
            <div className="orgstruct-head">
              <strong>{group.label}</strong>
              <span className="toolbar-meta">{group.hint}</span>
              <div style={{ flex: 1 }} />
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void addPost(group.level, null)}>
                ＋ 岗位
              </Button>
            </div>
            <ul className="orgstruct-list">
              {group.list.map((post, i) => (
                <li key={post.id} className="orgstruct-row">
                  {postRowInner(post, group.list, i, false)}
                </li>
              ))}
              {group.list.length ? null : <li className="toolbar-meta">这一层还没有岗位，点「＋ 岗位」加一个。</li>}
            </ul>
          </section>
        ))}

        <section className="orgstruct-sec">
          <div className="orgstruct-head">
            <strong>部门</strong>
            <span className="toolbar-meta">部门顺序 = 机构图部门层从左到右的顺序；新部门自带一个负责人岗位</span>
          </div>
          <div className="filters" style={{ marginBottom: 8 }}>
            <input
              className="input"
              style={{ maxWidth: 240 }}
              placeholder="新部门名称，回车添加"
              value={newDept}
              onChange={(e) => setNewDept(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || !newDept.trim() || busy) return;
                const name = newDept.trim();
                void run(async () => {
                  await api.orgDeptSave({ projectId, name, sortNo: structure.departments.length });
                  setNewDept('');
                  setNotice(`已新建部门「${name}」，并带了一个负责人岗位`);
                });
              }}
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || !newDept.trim()}
              onClick={() =>
                void run(async () => {
                  const name = newDept.trim();
                  await api.orgDeptSave({ projectId, name, sortNo: structure.departments.length });
                  setNewDept('');
                  setNotice(`已新建部门「${name}」，并带了一个负责人岗位`);
                })
              }
            >
              ＋ 部门
            </Button>
          </div>

          {structure.departments.map((dept, di) => {
            // 负责人排第一，其余按 sort_no
            const list = [...dept.posts].sort(
              (a, b) => (b.leader ? 1 : 0) - (a.leader ? 1 : 0) || bySort(a, b),
            );
            return (
              <div key={dept.id} className="orgstruct-dept">
                <div className="orgstruct-row">
                  <span className="orgstruct-level">部门</span>
                  <input
                    className="input"
                    key={`${dept.id}:${dept.name}`}
                    aria-label="部门名称"
                    title="回车或移开光标即保存，Esc 还原；改名会同步人员台账的归口与负责人岗位名"
                    {...nameField(dept.name, (v) => renameDept(dept.id, dept.name, v))}
                  />
                  <Button size="sm" variant="quiet" disabled={busy || di === 0} onClick={() => void moveDept(di, -1)} aria-label="部门上移">
                    ↑
                  </Button>
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={busy || di === structure.departments.length - 1}
                    onClick={() => void moveDept(di, 1)}
                    aria-label="部门下移"
                  >
                    ↓
                  </Button>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => void addPost(4, dept.id)}>
                    ＋ 岗位
                  </Button>
                  {deleteButton(dept.id, dept.name, () => void deleteDept(dept.id, dept.name))}
                </div>
                <ul className="orgstruct-list">
                  {list.map((post, pi) => (
                    <li key={post.id} className="orgstruct-row orgstruct-post">
                      {postRowInner(post, list, pi, true)}
                    </li>
                  ))}
                  {dept.posts.length ? null : (
                    <li className="toolbar-meta">这个部门还没有岗位，点「＋ 岗位」加一个。</li>
                  )}
                </ul>
              </div>
            );
          })}
        </section>
      </div>
    </Sheet>
  );
}
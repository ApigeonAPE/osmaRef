import { describe, expect, it } from 'vitest';
import { parseTeamsTable } from '../apps/desktop/src/renderer/src/team-paste';

const PLAYER_DOC_SAMPLE = `UserID  Username    Team (optional)
20126778\tadzuki\t插奈特幼儿园
14502713\tPh4nt0mx\t我不到啊
32739668\tAkizukiKanna225\tTeam Falcoms
15889545\tchenziao\t我不到啊
12031289\tbeta dust\t白毛红瞳双马尾
34215813\tlinjiu09\tTeam Falcoms
30174043\tSikari_Fracture\tTeam Falcoms
38271402\tkasanagi\t白毛红瞳双马尾
37668413\tSTARROAD\t我不到啊
38607428\tcminusa\t插奈特幼儿园
16424668\tTianzyu\t插奈特幼儿园
37803200\tNiJiKa11\t白毛红瞳双马尾
37941525\tLingyan\t白毛红瞳双马尾
36148388\tzxingtsai\t我不到啊
38902659\tYumekui\t插奈特幼儿园
39243177\tFareeda030\tTeam Falcoms
27392907\tCrane1040\t`;

describe('parseTeamsTable', () => {
  it('groups players by team and turns teamless rows into solo teams', () => {
    const teams = parseTeamsTable(PLAYER_DOC_SAMPLE);
    expect(teams).toHaveLength(5);

    expect(teams[0]).toEqual({
      name: '插奈特幼儿园',
      members: [
        { userId: 20126778, username: 'adzuki' },
        { userId: 38607428, username: 'cminusa' },
        { userId: 16424668, username: 'Tianzyu' },
        { userId: 38902659, username: 'Yumekui' },
      ],
    });
    expect(teams[1]!.name).toBe('我不到啊');
    expect(teams[1]!.members).toHaveLength(4);
    expect(teams[2]!.name).toBe('Team Falcoms');
    expect(teams[2]!.members).toHaveLength(4);
    expect(teams[3]!.name).toBe('白毛红瞳双马尾');
    expect(teams[3]!.members.map((member) => member.username)).toEqual([
      'beta dust',
      'kasanagi',
      'NiJiKa11',
      'Lingyan',
    ]);
    expect(teams[4]).toEqual({
      name: 'Crane1040',
      members: [{ userId: 27392907, username: 'Crane1040' }],
    });
  });

  it('supports user URLs, missing usernames, case-insensitive team merging and deduplication', () => {
    const input = [
      '"https://osu.ppy.sh/users/1001\tAlice\tAlpha',
      '#1002\t\talpha',
      '1002\tBob\tAlpha',
      '1003"',
    ].join('\n');

    expect(parseTeamsTable(input)).toEqual([
      {
        name: 'Alpha',
        members: [
          { userId: 1001, username: 'Alice' },
          { userId: 1002, username: 'Bob' },
        ],
      },
      {
        name: '#1003',
        members: [{ userId: 1003, username: '' }],
      },
    ]);
  });
});

export interface ScheduleTeam {
  id: string;
  name: string;
}

export interface FixtureSeed {
  homeTeam: string;
  awayTeam: string;
  homeTeamId: string;
  awayTeamId: string;
}

export function generateRoundRobinFixtures(teams: ScheduleTeam[]): FixtureSeed[] {
  const fixtures: FixtureSeed[] = [];
  for (let i = 0; i < teams.length; i++) {
    for (let j = i + 1; j < teams.length; j++) {
      fixtures.push({
        homeTeam: teams[i].name,
        awayTeam: teams[j].name,
        homeTeamId: teams[i].id,
        awayTeamId: teams[j].id,
      });
      fixtures.push({
        homeTeam: teams[j].name,
        awayTeam: teams[i].name,
        homeTeamId: teams[j].id,
        awayTeamId: teams[i].id,
      });
    }
  }
  return fixtures;
}

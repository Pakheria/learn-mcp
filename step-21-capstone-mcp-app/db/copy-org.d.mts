export interface CopyOrgQuery {
  text: string;
  params: string[];
}

export function copyOrgQueries(orgId: string): CopyOrgQuery[];

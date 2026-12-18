// Fixed operations shared by the project provider and the consent-scoped reader.
export const projectQueries = {
  Projects: `query Projects($owner:String!,$cursor:String){organization(login:$owner){projectsV2(first:50,after:$cursor){nodes{id title number public}pageInfo{hasNextPage endCursor}}}}`,
  Fields: `query Fields($owner:String!,$number:Int!){organization(login:$owner){projectV2(number:$number){id public fields(first:100){nodes{... on ProjectV2FieldCommon{id name dataType} ... on ProjectV2SingleSelectField{options{id name}}}pageInfo{hasNextPage endCursor}}}}}`,
  PrivateRepositories:
    "query PrivateRepositories($ids:[ID!]!){nodes(ids:$ids){... on Repository{id nameWithOwner visibility}}}",
} as const;

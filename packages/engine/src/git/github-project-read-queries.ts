// Fixed operations shared by the project provider and the consent-scoped reader.
export const projectQueries = {
  Projects: `query Projects($owner:String!,$cursor:String){organization(login:$owner){projectsV2(first:50,after:$cursor){nodes{id title number public}pageInfo{hasNextPage endCursor}}}}`,
  Fields: `query Fields($owner:String!,$number:Int!){organization(login:$owner){projectV2(number:$number){id public fields(first:100){nodes{... on ProjectV2FieldCommon{id name dataType} ... on ProjectV2SingleSelectField{options{id name}}}pageInfo{hasNextPage endCursor}}}}}`,
  PrivateDetails: `query PrivateDetails($owner:String!, $number:Int!, $itemId:ID!, $repositoryId:ID!) {
    organization(login:$owner) {
      projectV2(number:$number) {
        id public
        fields(first:100) {
          pageInfo { hasNextPage }
          nodes {
            ... on ProjectV2FieldCommon { id name dataType }
            ... on ProjectV2SingleSelectField { options { id name } }
          }
        }
      }
    }
    repository: node(id:$repositoryId) {
      ... on Repository {
        id nameWithOwner visibility isArchived
        labels(first:100) { pageInfo { hasNextPage } nodes { id name } }
        assignableUsers(first:100) { pageInfo { hasNextPage } nodes { id login } }
      }
    }
    item: node(id:$itemId) {
      ... on ProjectV2Item {
        id isArchived project { id public }
        fieldValues(first:100) {
          pageInfo { hasNextPage }
          nodes {
            ... on ProjectV2ItemFieldSingleSelectValue { optionId field { ... on ProjectV2FieldCommon { id } } }
            ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { id } } }
            ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2FieldCommon { id } } }
            ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2FieldCommon { id } } }
          }
        }
        content {
          __typename
          ... on Issue {
            id url title body updatedAt viewerCanUpdate locked
            repository { id visibility nameWithOwner }
            labels(first:100) { pageInfo { hasNextPage } nodes { id name } }
            assignees(first:100) { pageInfo { hasNextPage } nodes { id login } }
            comments(last:20) { pageInfo { hasPreviousPage } nodes { id author { login } body createdAt url } }
          }
        }
      }
    }
  }`,
  PrivateRepositories:
    "query PrivateRepositories($ids:[ID!]!){nodes(ids:$ids){... on Repository{id nameWithOwner visibility viewerPermission}}}",
} as const;

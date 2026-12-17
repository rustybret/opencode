// Artifact-only CI for the fork, run on Cloudhome. Builds every native target
// and keeps the binaries as Jenkins artifacts; publishing stays in the GitHub
// workflows (.github/workflows/release.yml).
//
// Trigger/polling (githubPush(), branch head detection) is configured on the
// Jenkins job, not here.

pipeline {
  agent any
  options {
    timeout(time: 120, unit: 'MINUTES')
    disableConcurrentBuilds()
    buildDiscarder(logRotator(numToKeepStr: '10'))
  }
  stages {
    stage('Checkout') {
      steps {
        checkout scm
      }
    }
    stage('Install') {
      steps {
        sh 'bun install --frozen-lockfile'
      }
    }
    stage('Typecheck') {
      steps {
        dir('packages/opencode') {
          sh 'bun typecheck'
        }
      }
    }
    stage('HTTP API tests') {
      steps {
        dir('packages/opencode') {
          sh 'bun run test:httpapi'
        }
      }
    }
    stage('Build') {
      steps {
        dir('packages/opencode') {
          // All targets; `bun script/build.ts --single` would build only the agent platform.
          sh 'bun run build'
        }
      }
    }
  }
  post {
    always {
      archiveArtifacts artifacts: 'packages/opencode/dist/**/bin/opencode,packages/opencode/dist/**/package.json', allowEmptyArchive: true, fingerprint: true
    }
  }
}
